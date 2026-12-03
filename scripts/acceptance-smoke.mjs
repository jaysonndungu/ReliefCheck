// Read public workflows and authorization denials. Never calls Gemini, changes evidence,
// clears the corpus, runs retention, or fetches the submitted synthetic appeal target.
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { disastersResponseSchema,appealReviewResponseSchema,comparisonListResponseSchema,sourceEvidenceResponseSchema } from '@reliefcheck/contracts'

const [origin,output]=process.argv.slice(2)
if(!origin)throw new Error('Usage: acceptance-smoke.mjs <deployment-origin> [new-results-file.json]')
const base=new URL(origin)
if(base.pathname!=='/'||!['http:','https:'].includes(base.protocol))throw new Error('Provide an exact HTTP(S) deployment origin')
const results=[]
let cookie=''
async function request(path,method='GET',body,expected=200,headers={}){
 const started=performance.now()
 const response=await fetch(new URL(path,base),{method,signal:AbortSignal.timeout(30000),headers:{accept:path.startsWith('/api/')?'application/json':'text/html',origin:base.origin,...(cookie?{cookie}:{}),...(body?{'content-type':'application/json'}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})})
 const cookies=response.headers.getSetCookie?.()??[]
 if(cookies.length)cookie=cookies.map(value=>value.split(';')[0]).join('; ')
 const html=(response.headers.get('content-type')??'').includes('text/html')
 const value=html?await response.text():await response.json()
 const pass=response.status===expected
 results.push({path,method,status:response.status,expected,pass,latencyMs:Math.round(performance.now()-started),requestId:response.headers.get('x-request-id')})
 if(!pass)throw new Error(`Unexpected status for ${method} ${path}: ${response.status}`)
 return {response,value}
}
try{
 const root=await request('/')
 if(!root.response.headers.get('content-security-policy')?.includes("script-src 'self'"))throw new Error('Deployed HTML CSP is missing')
 for(const route of ['/staff/login','/admin/logs','/admin/performance','/admin/recovery','/appeal','/compare'])await request(route)
 await request('/api/v1/health/live')
 await request('/api/v1/health/ready')
 const snapshot=(await request('/api/v1/corpus/snapshot')).value
 const disasters=disastersResponseSchema.parse((await request('/api/v1/disasters')).value).disasters
 if(disasters.length!==2)throw new Error('Both disaster records are required')
 const sourceVersion=process.env.RELIEFCHECK_SOURCE_VERSION_ID
 if(sourceVersion){
  await request(`/sources/${encodeURIComponent(sourceVersion)}`)
  sourceEvidenceResponseSchema.parse((await request(`/api/v1/sources/${encodeURIComponent(sourceVersion)}?releaseId=${encodeURIComponent(snapshot.releaseId)}&epoch=${snapshot.epoch}`)).value)
 }
 for(const path of ['/admin/me','/admin/metrics','/admin/logs','/admin/operations','/admin/kb','/admin/dataset/capabilities'])await request(`/api/v1${path}`,'GET',undefined,401)
 for(const disaster of disasters){
  comparisonListResponseSchema.parse((await request(`/api/v1/channels?disasterId=${encodeURIComponent(disaster.id)}`)).value)
  const review=appealReviewResponseSchema.parse((await request('/api/v1/appeals/review','POST',{requestId:randomUUID(),disasterId:disaster.id,input:'https://unknown.reliefcheck.test'})).value)
  if(review.result.status!=='insufficient_evidence')throw new Error('Synthetic unknown target unexpectedly has reviewed evidence')
 }
 await request('/api/v1/chat','POST',{requestId:randomUUID(),disasterId:disasters[0].id,question:'Origin check only'},403,{origin:'https://untrusted.reliefcheck.test'})
 const token=process.env.RELIEFCHECK_STAFF_TOKEN
 if(token){
  for(const path of ['/admin/me','/admin/metrics','/admin/logs','/admin/operations'])await request(`/api/v1${path}`,'GET',undefined,200,{authorization:`Bearer ${token}`})
 }
 const report={checkedAt:new Date().toISOString(),origin:base.origin,snapshot,providerCalls:0,authenticatedStaffChecked:!!token,sourceEvidenceChecked:!!sourceVersion,results,passed:true}
 if(output)await writeFile(output,JSON.stringify(report,null,2)+'\n',{flag:'wx'})
 console.log(JSON.stringify({passed:true,checks:results.length,snapshot,providerCalls:0,authenticatedStaffChecked:!!token,sourceEvidenceChecked:!!sourceVersion}))
}catch(error){
 if(output)await writeFile(output,JSON.stringify({checkedAt:new Date().toISOString(),origin:base.origin,passed:false,results},null,2)+'\n',{flag:'wx'})
 console.error(error instanceof Error?error.message:'Hosted acceptance check failed');process.exitCode=1
}
