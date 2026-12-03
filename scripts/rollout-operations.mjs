// Explicit operator workflow. Dumps stay outside the repository; secrets travel only in
// inherited environment variables and a private CA file, never in command arguments/output.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve, relative, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID, createHash } from 'node:crypto'
import pg from 'pg'

const [action, directory, ...options] = process.argv.slice(2)
if (!['backup','verify','apply'].includes(action) || !directory) throw new Error('Usage: rollout-operations.mjs backup|verify|apply <private-backup-directory>')
const dir=resolve(directory), privateRoot=resolve(homedir(),'.codex','private')
const subpath=relative(privateRoot,dir)
if(!subpath||subpath.startsWith('..')||isAbsolute(subpath)) throw new Error('Backup must be in a named directory beneath ~/.codex/private')
const selected=options.find(option=>option.startsWith('--only='))?.slice(7)
const names=selected?[selected]:['0009_operations.sql','0010_release_retention.sql','0011_request_key_bounds.sql','0012_telemetry_access.sql']
if(names.some(name=>!/^\d{4}_[a-z_]+\.sql$/.test(name)))throw new Error('Invalid migration filename')
const migrations=await Promise.all(names.map(async name=>{
 const sql=await readFile(`db/migrations/${name}`,'utf8')
 return {name,sql,sha256:createHash('sha256').update(sql).digest('hex')}
}))
const hashes=migrations.map(({sql,...entry})=>entry)
const fingerprintSQL=`SELECT jsonb_build_object(
 'state',(SELECT to_jsonb(s) FROM relief.kb_state s),
 'sources',(SELECT jsonb_agg(to_jsonb(v) ORDER BY id) FROM relief.source_versions v),
 'releases',(SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM relief.releases r),
 'members',(SELECT jsonb_agg(to_jsonb(m) ORDER BY release_id,source_version_id) FROM relief.release_sources m),
 'chunks',(SELECT count(*) FROM relief.chunks),
 'embeddings',(SELECT count(*) FROM relief.chunk_embeddings)) AS value`
const run=(args,env=process.env,input)=>{
 const result=spawnSync('docker',args,{env,input,encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024})
 if(result.status!==0) {
  const stage=args.includes('pg_restore')?'pg_restore':args.includes('psql')?'psql':args.includes('pg_dump')?'pg_dump':args[0]
  writeFileSync(resolve(dir,'operator-failure.txt'),result.stderr||result.error?.message||'Unknown subprocess failure',{mode:0o600})
  throw new Error(`Docker operator step ${stage} failed (${result.status??'timeout'}). Details are in the private backup directory.`)
 }
 return result.stdout.trim()
}
const connect=()=>{
 if(!process.env.CORPUS_OPERATOR_DATABASE_URL||!process.env.DATABASE_CA_CERT) throw new Error('Operator connection and verified TLS CA are required')
 const url=new URL(process.env.CORPUS_OPERATOR_DATABASE_URL)
 url.searchParams.delete('sslmode')
 return {url,pool:new pg.Pool({connectionString:url.href,ssl:{rejectUnauthorized:true,ca:process.env.DATABASE_CA_CERT},max:1,connectionTimeoutMillis:8000,statement_timeout:30000})}
}
try {
 if(action==='backup'){
  await mkdir(dir,{recursive:true,mode:0o700})
  const {url,pool}=connect()
  try {
   const fingerprint=(await pool.query(fingerprintSQL)).rows[0].value
   const version=Number((await pool.query('SHOW server_version_num')).rows[0].server_version_num)
   if(version>=180000)throw new Error('Use a matching newer dump image for this database version')
   await writeFile(resolve(dir,'database-ca.crt'),process.env.DATABASE_CA_CERT,{flag:'wx',mode:0o600})
   const pgEnv={...process.env,PGHOST:url.hostname,PGPORT:url.port||'5432',PGDATABASE:url.pathname.slice(1)||'postgres',PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGSSLMODE:'verify-full',PGSSLROOTCERT:'/backup/database-ca.crt'}
   run(['run','--rm','--mount',`type=bind,source=${dir},target=/backup`,...['PGHOST','PGPORT','PGDATABASE','PGUSER','PGPASSWORD','PGSSLMODE','PGSSLROOTCERT'].flatMap(name=>['-e',name]),'pgvector/pgvector:pg17','pg_dump','-Fc','--schema=relief','--file=/backup/relief-before-operations.dump'],pgEnv)
   run(['run','--rm','--mount',`type=bind,source=${dir},target=/backup,readonly`,'pgvector/pgvector:pg17','pg_restore','--list','/backup/relief-before-operations.dump'])
   const after=(await pool.query(fingerprintSQL)).rows[0].value
   if(JSON.stringify(after)!==JSON.stringify(fingerprint))throw new Error('Corpus changed during backup; create a fresh backup')
   await writeFile(resolve(dir,'backup.json'),JSON.stringify({createdAt:new Date().toISOString(),target:{host:url.hostname,user:decodeURIComponent(url.username),database:url.pathname},fingerprint,migrations:hashes},null,2),{flag:'wx',mode:0o600})
   console.log('Created and listed a private schema backup. No database or Storage objects changed.')
  }finally{await pool.end()}
 }else if(action==='verify'){
  const backup=JSON.parse(await readFile(resolve(dir,'backup.json'),'utf8'))
  if(JSON.stringify(backup.migrations)!==JSON.stringify(hashes))throw new Error('Migration files changed since backup')
  const name=`reliefcheck-operations-restore-${randomUUID()}`
  let created=false
  try {
   run(['run','--name',name,'-e','POSTGRES_PASSWORD=local-only','-e','POSTGRES_DB=restorecheck','--mount',`type=bind,source=${dir},target=/backup,readonly`,'-d','pgvector/pgvector:pg17']);created=true
   let ready=false
   for(let attempt=0;attempt<60;attempt++){
    // The image's temporary initialization server accepts Unix sockets before the
    // target database exists. TCP becomes ready only on the final server.
    const result=spawnSync('docker',['exec',name,'pg_isready','-h','127.0.0.1','-U','postgres','-d','restorecheck'],{encoding:'utf8'})
    if(result.status===0){ready=true;break}
    await new Promise(resolve=>setTimeout(resolve,250))
   }
   if(!ready)throw new Error('Disposable restore database did not become ready')
   const sql=text=>run(['exec','-i',name,'psql','-U','postgres','-d','restorecheck','-v','ON_ERROR_STOP=1','-At'],process.env,text)
   sql('CREATE SCHEMA extensions; CREATE EXTENSION vector WITH SCHEMA extensions; CREATE ROLE reliefcheck_app; CREATE ROLE anon; CREATE ROLE authenticated;')
   run(['exec',name,'pg_restore','-U','postgres','-d','restorecheck','--no-owner','--no-acl','--exit-on-error','/backup/relief-before-operations.dump'])
   const before=JSON.parse(sql(fingerprintSQL))
   for(const migration of migrations)sql(migration.sql)
   const after=JSON.parse(sql(fingerprintSQL))
   if(JSON.stringify(before)!==JSON.stringify(after)||JSON.stringify(before)!==JSON.stringify(backup.fingerprint))throw new Error('Restored or migrated corpus fingerprint differs')
   sql("SELECT relief.operations_command('capacity',NULL,'{}');")
   await writeFile(resolve(dir,'verified.json'),JSON.stringify({verifiedAt:new Date().toISOString(),unchangedCorpus:true,migrations:hashes},null,2),{flag:'wx',mode:0o600})
   console.log(`Restored the backup in disposable pgvector, applied ${migrations.length} migration(s), and verified unchanged corpus data.`)
  }finally{if(created)run(['rm','-f',name])}
 }else{
  const backup=JSON.parse(await readFile(resolve(dir,'backup.json'),'utf8'))
  const verified=JSON.parse(await readFile(resolve(dir,'verified.json'),'utf8'))
  if(!verified.unchangedCorpus||JSON.stringify(verified.migrations)!==JSON.stringify(hashes)||JSON.stringify(backup.migrations)!==JSON.stringify(hashes))throw new Error('A restore check of these exact migrations is required')
  const {url,pool}=connect()
  try {
   if(url.hostname!==backup.target.host||decodeURIComponent(url.username)!==backup.target.user||url.pathname!==backup.target.database)throw new Error('Operator target differs from the backed-up database')
   const client=await pool.connect()
   try {
    await client.query('BEGIN')
    await client.query("SET LOCAL lock_timeout='5s'")
    await client.query('SELECT 1 FROM relief.kb_state WHERE singleton FOR UPDATE')
    const before=(await client.query(fingerprintSQL)).rows[0].value
    if(JSON.stringify(before)!==JSON.stringify(backup.fingerprint))throw new Error('Corpus changed since backup; repeat backup and restore checks')
    const installed=(await client.query("SELECT to_regprocedure('relief.operations_command_v9(text,uuid,jsonb)') IS NOT NULL AS installed")).rows[0].installed
    if(installed&&names.includes('0009_operations.sql'))throw new Error('Operational migrations already installed; inspect the existing deployment receipt before retrying')
    for(const migration of migrations){
      const body=migration.sql.replace(/^BEGIN;\r?\n/m,'').replace(/^COMMIT;\s*$/m,'')
      await client.query(body)
    }
    const after=(await client.query(fingerprintSQL)).rows[0].value
    if(JSON.stringify(before)!==JSON.stringify(after))throw new Error('Corpus fingerprint changed; rollback')
    await client.query('COMMIT')
    await writeFile(resolve(dir,'applied.json'),JSON.stringify({appliedAt:new Date().toISOString(),unchangedCorpus:true,migrations:hashes},null,2),{flag:'wx',mode:0o600})
    console.log(`Applied ${names.join(', ')} atomically. Active release, epoch, source versions and evidence dates are unchanged.`)
   }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  }finally{await pool.end()}
 }
}catch(error){
 console.error(error instanceof Error && !('code' in error)?error.message:'Operator workflow failed. Inspect the private backup and database state before retrying.')
 process.exitCode=1
}
