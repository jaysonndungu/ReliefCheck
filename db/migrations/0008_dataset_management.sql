-- US05: additive staff dataset workflow. Migration-owner execution only.
BEGIN;
CREATE FUNCTION relief.dataset_hash(value jsonb) RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT encode(sha256(convert_to(value::text,'UTF8')),'hex')
$$;
CREATE TABLE relief.dataset_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('source','record','url')),
 revision integer NOT NULL DEFAULT 1 CHECK(revision>0), status text NOT NULL DEFAULT 'draft'
 CHECK(status IN ('draft','awaiting_review','approved','rejected','archived')),
 metadata jsonb NOT NULL, artifact_id uuid, approved_version_id uuid,
 created_by uuid NOT NULL REFERENCES relief.staff_roles(user_id),updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE relief.dataset_artifacts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), item_id uuid NOT NULL REFERENCES relief.dataset_items,
 intake_hash text NOT NULL, content jsonb NOT NULL CHECK(octet_length(content::text)<=2000000),
 created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(item_id,intake_hash)
);
ALTER TABLE relief.dataset_items ADD FOREIGN KEY(artifact_id) REFERENCES relief.dataset_artifacts;
CREATE TABLE relief.dataset_revisions (
 item_id uuid NOT NULL REFERENCES relief.dataset_items,revision integer NOT NULL, snapshot jsonb NOT NULL,
 actor_id uuid NOT NULL REFERENCES relief.staff_roles(user_id),occurred_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(item_id,revision)
);
CREATE TABLE relief.dataset_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL CHECK(kind IN ('intake','build')),
 item_id uuid REFERENCES relief.dataset_items, item_revision integer, payload jsonb NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','extracting','awaiting_review','embedding','validating','ready','retryable_failed','failed','cancelled','published')),
 completed integer NOT NULL DEFAULT 0,total integer NOT NULL DEFAULT 0,error_code text,retry_at timestamptz,
 target_release_id uuid REFERENCES relief.releases,expected_epoch integer,
 lease_token uuid,lease_until timestamptz,created_by uuid NOT NULL REFERENCES relief.staff_roles(user_id),created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX dataset_one_intake ON relief.dataset_jobs(item_id,item_revision,(payload->>'intakeHash')) WHERE kind='intake' AND status<>'cancelled';
CREATE TABLE relief.dataset_operations(request_id uuid PRIMARY KEY,actor_id uuid NOT NULL,action text NOT NULL,payload_hash text NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),client_hash text);
CREATE TABLE relief.dataset_audit(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,actor_id uuid NOT NULL,action text NOT NULL,item_id uuid,revision integer,occurred_at timestamptz NOT NULL DEFAULT now(),request_id uuid,job_id uuid,target_release_id uuid,epoch_before integer,epoch_after integer,reason text NOT NULL DEFAULT '' CHECK(char_length(reason)<=1000));
CREATE TABLE relief.dataset_build_slot(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),kind text NOT NULL CHECK(kind IN ('dataset','recovery','cli')),owner_id uuid NOT NULL,expires_at timestamptz);

-- Version metadata changes get a real new identity, with the old version retained.
ALTER TABLE relief.source_versions ADD COLUMN provenance_url text,ADD COLUMN authority text NOT NULL DEFAULT 'context' CHECK(authority IN ('primary','warning','context')),
 ADD COLUMN disaster_tags uuid[] NOT NULL DEFAULT '{}',ADD COLUMN artifact_hash text,ADD COLUMN dataset_artifact_id uuid REFERENCES relief.dataset_artifacts;
CREATE FUNCTION relief.source_identity(source uuid,raw text,extractor text,cleaned text,title text,publisher text,lang text,published date,reviewer uuid,reviewed timestamptz,provenance text,authority text,tags uuid[])
RETURNS text LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT relief.dataset_hash(jsonb_build_array(source,raw,extractor,cleaned,title,publisher,lang,published,reviewer,
 to_char(reviewed AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US'),provenance,authority,tags))
$$;
ALTER TABLE relief.source_versions DISABLE TRIGGER freeze_source_versions;
UPDATE relief.source_versions v SET provenance_url=s.canonical_url,disaster_tags=ARRAY(SELECT disaster_id FROM relief.source_disasters d WHERE d.source_version_id=v.id ORDER BY disaster_id)
 FROM relief.sources s WHERE s.id=v.source_id;
UPDATE relief.source_versions v SET artifact_hash=relief.source_identity(source_id,content_hash,extraction_version,cleaned_text,title,publisher,language,publication_date,reviewed_by,reviewed_at,provenance_url,authority,disaster_tags);
ALTER TABLE relief.source_versions ENABLE TRIGGER freeze_source_versions;
ALTER TABLE relief.source_versions ALTER COLUMN artifact_hash SET NOT NULL;
ALTER TABLE relief.source_versions ALTER COLUMN artifact_hash SET DEFAULT repeat('0',64);
ALTER TABLE relief.source_versions DROP CONSTRAINT source_versions_source_id_content_hash_extraction_version_key;
ALTER TABLE relief.source_versions ADD UNIQUE(source_id,content_hash,extraction_version,artifact_hash);
ALTER TABLE relief.campaign_versions ADD COLUMN organization_display_name text;
ALTER TABLE relief.campaign_needs ADD COLUMN display_label text;
ALTER TABLE relief.campaign_versions DISABLE TRIGGER freeze_registry;
ALTER TABLE relief.campaign_needs DISABLE TRIGGER freeze_registry;
UPDATE relief.campaign_versions c SET organization_display_name=o.display_name FROM relief.organizations o WHERE o.id=c.organization_id;
UPDATE relief.campaign_needs cn SET display_label=n.label FROM relief.needs n WHERE n.id=cn.need_id;
ALTER TABLE relief.campaign_versions ENABLE TRIGGER freeze_registry;
ALTER TABLE relief.campaign_needs ENABLE TRIGGER freeze_registry;

-- Adopt retained reviewed source metadata into the website without refetching or renewing review dates.
-- Older CLI originals may not exist in Storage; explicitly label that limitation.
INSERT INTO relief.dataset_items(id,kind,status,metadata,approved_version_id,created_by,updated_at)
SELECT v.source_id,'source','approved',jsonb_build_object('title',v.title,'publisher',v.publisher,'language',v.language,
 'publicationDate',v.publication_date,'disasterIds',v.disaster_tags,'authority',v.authority,'provenanceUrl',v.provenance_url),v.id,v.reviewed_by,v.reviewed_at
FROM (SELECT DISTINCT ON(source_id) * FROM relief.source_versions WHERE review_state='approved' ORDER BY source_id,reviewed_at DESC,id) v;
INSERT INTO relief.dataset_artifacts(item_id,intake_hash,content)
SELECT i.id,relief.dataset_hash(jsonb_build_array('legacy',v.id)),jsonb_build_object('extractorVersion',v.extraction_version,
 'raw',jsonb_build_object('key','unavailable/legacy','hash',v.content_hash,'bytes',0,'mime','text/plain','filename','retained-text-only.txt'),
 'document',jsonb_build_object('sourceId',i.id,'contentHash',v.content_hash,'title',v.title,'language',v.language,'publicationDate',v.publication_date,
 'retrievedAt',v.retrieved_at,'blocks',jsonb_build_array(jsonb_build_object('text',v.cleaned_text,'page',NULL,'heading',NULL)),'warnings',jsonb_build_array('Original snapshot is unavailable for this legacy CLI source; review retained text.')),
 'preparation',jsonb_build_object('cleanedHash',encode(sha256(convert_to(v.cleaned_text,'UTF8')),'hex'),'preprocessingVersion',v.extraction_version,
 'blocks',jsonb_build_array(jsonb_build_object('text',v.cleaned_text,'page',NULL,'heading',NULL,'blockIndex',0)),
 'chunks',COALESCE((SELECT jsonb_agg(jsonb_build_object('ordinal',c.ordinal,'text',c.text,'textHash',c.text_hash,'page',NULL,
 'heading',CASE WHEN c.locator ~ '^Passage [0-9]+$' THEN NULL ELSE NULLIF(regexp_replace(c.locator,'^Page [0-9]+( / )?',''),'') END) ORDER BY c.ordinal) FROM relief.chunks c WHERE c.source_version_id=v.id),'[]'),
 'flags',jsonb_build_array('retained_text_only'),'adapterWarnings','[]'::jsonb,'needsReview',true))
FROM relief.dataset_items i JOIN relief.source_versions v ON v.id=i.approved_version_id;
UPDATE relief.dataset_items i SET artifact_id=a.id FROM relief.dataset_artifacts a WHERE a.item_id=i.id;

-- Stable logical IDs are carried into editable registry drafts; approval derives fresh exact excerpts.
INSERT INTO relief.dataset_items(kind,status,metadata,approved_version_id,created_by,updated_at)
SELECT 'record','approved',jsonb_build_object('kind','campaign','logicalId',c.campaign_id,'disasterId',c.disaster_id,
 'matchScope',c.match_scope,'matchValue',c.match_value,'hostScopeReviewed',c.match_scope='host','evidence','[]'::jsonb,
 'organizationId',c.organization_id,'organizationName',COALESCE(c.organization_display_name,o.display_name),'campaignName',c.campaign_name,
 'officialChannelUrl',c.official_channel_url,'primaryEvidenceConfirmed',true,'reviewExpiresAt',c.review_expires_at,
 'effectiveFrom',c.effective_from,'effectiveUntil',c.effective_until,'limitations',to_jsonb(c.limitations),
 'needs',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',n.id,'slug',n.slug,'label',COALESCE(cn.display_label,n.label))) FROM relief.campaign_needs cn JOIN relief.needs n ON n.id=cn.need_id WHERE cn.campaign_version_id=c.id),'[]')),
 c.id,c.reviewed_by,c.reviewed_at FROM (SELECT DISTINCT ON(campaign_id) * FROM relief.campaign_versions cv WHERE cv.state='approved' AND match_scope IS NOT NULL ORDER BY campaign_id,reviewed_at DESC,id) c JOIN relief.organizations o ON o.id=c.organization_id;
INSERT INTO relief.dataset_items(kind,status,metadata,approved_version_id,created_by,updated_at)
SELECT 'record','approved',jsonb_build_object('kind','warning','logicalId',w.warning_id,'disasterId',w.disaster_id,'matchScope',w.match_scope,
 'matchValue',w.match_value,'hostScopeReviewed',w.match_scope='host','evidence','[]'::jsonb,'title',w.title,'publicationDate',w.publication_date,'retracted',w.retracted,'supersedes',w.supersedes),
 w.id,w.reviewed_by,w.reviewed_at FROM (SELECT DISTINCT ON(warning_id) * FROM relief.warning_versions wv WHERE wv.state='approved' ORDER BY warning_id,reviewed_at DESC,id) w;

CREATE FUNCTION relief.dataset_item_json(i relief.dataset_items) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,relief AS $$
 SELECT jsonb_build_object('id',i.id,'kind',i.kind,'revision',i.revision,'status',i.status,'metadata',i.metadata,
 'artifactId',i.artifact_id,'approvedVersionId',i.approved_version_id,'hash',relief.dataset_hash(jsonb_build_array(i.revision,i.metadata,i.artifact_id)), 'updatedAt',i.updated_at)
$$;
INSERT INTO relief.dataset_revisions SELECT id,revision,relief.dataset_item_json(i),created_by,updated_at FROM relief.dataset_items i;

CREATE FUNCTION relief.dataset_job_json(j relief.dataset_jobs) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT jsonb_build_object('id',j.id,'kind',j.kind,'itemId',j.item_id,'status',j.status,'completed',j.completed,'total',j.total,
 'errorCode',j.error_code,'retryAt',j.retry_at,'targetReleaseId',j.target_release_id,'createdAt',j.created_at,
 'sourceVersionIds',COALESCE(j.payload->'sourceVersionIds','[]'),'campaignVersionIds',COALESCE(j.payload->'campaignVersionIds','[]'),'warningVersionIds',COALESCE(j.payload->'warningVersionIds','[]'))
$$;
CREATE FUNCTION relief.dataset_slot_claim(owner_kind text,owner uuid) RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,relief AS $$
BEGIN
 PERFORM 1 FROM relief.kb_state WHERE singleton FOR UPDATE;
 DELETE FROM relief.dataset_build_slot WHERE kind='cli' AND expires_at<clock_timestamp();
 IF EXISTS(SELECT 1 FROM relief.dataset_build_slot WHERE (kind,owner_id) IS DISTINCT FROM (owner_kind,owner))
 OR (owner_kind<>'recovery' AND EXISTS(SELECT 1 FROM relief.recovery_jobs WHERE status IN ('building','ready'))) THEN RAISE EXCEPTION 'BUILD_BUSY'; END IF;
 INSERT INTO relief.dataset_build_slot VALUES(true,owner_kind,owner,CASE WHEN owner_kind='cli' THEN clock_timestamp()+interval '60 seconds' END) ON CONFLICT(singleton) DO NOTHING;
END $$;

-- At most five vectors per fenced request. Caller has already locked and checked the job lease.
CREATE FUNCTION relief.dataset_apply_embeddings(job_id uuid,entries jsonb) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,relief AS $$
DECLARE job relief.dataset_jobs; entry jsonb; profile uuid; completed integer;
BEGIN
 SELECT * INTO job FROM relief.dataset_jobs WHERE id=job_id;
 IF jsonb_array_length(entries)>5 THEN RAISE EXCEPTION 'DATASET_CAPACITY'; END IF;
 SELECT embedding_profile_id INTO profile FROM relief.releases WHERE id=job.target_release_id;
 FOR entry IN SELECT value FROM jsonb_array_elements(entries) LOOP
   IF NOT EXISTS(SELECT 1 FROM relief.release_chunks WHERE release_id=job.target_release_id AND chunk_id=(entry->>'chunkId')::uuid) THEN RAISE EXCEPTION 'REGISTRY_EVIDENCE_INVALID'; END IF;
   INSERT INTO relief.chunk_embeddings(chunk_id,profile_id,embedding) VALUES((entry->>'chunkId')::uuid,profile,(entry->>'vector')::extensions.vector) ON CONFLICT DO NOTHING;
 END LOOP;
 SELECT count(*) INTO completed FROM relief.release_chunks rc WHERE rc.release_id=job.target_release_id
 AND EXISTS(SELECT 1 FROM relief.chunk_embeddings e WHERE e.chunk_id=rc.chunk_id AND e.profile_id=profile);
 RETURN completed;
END $$;
REVOKE ALL ON FUNCTION relief.dataset_apply_embeddings(uuid,jsonb) FROM PUBLIC;

CREATE FUNCTION relief.dataset_command(operation text,actor uuid,data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,relief AS $$
DECLARE role_name text; item relief.dataset_items; job relief.dataset_jobs; art relief.dataset_artifacts;
 cached relief.dataset_operations; state relief.kb_state; result jsonb; version uuid; profile uuid; lease uuid;
 key uuid; digest text; chunk jsonb; record jsonb; evidence jsonb; selected uuid; source_version uuid; locator text; excerpt text;
 source_meta jsonb; reviewed timestamptz; tags uuid[]; target uuid; slot_owner uuid;
BEGIN
 SELECT role INTO role_name FROM relief.staff_roles WHERE user_id=actor AND enabled;
 IF role_name IS NULL THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
 IF operation IN ('publish','url_review') AND role_name<>'admin' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
 IF operation='mutation_replay' THEN
   SELECT * INTO cached FROM relief.dataset_operations WHERE request_id=(data->>'requestId')::uuid;
   IF NOT FOUND THEN RETURN NULL; END IF;
   IF cached.actor_id<>actor OR cached.client_hash IS DISTINCT FROM data->>'clientHash' THEN RAISE EXCEPTION 'REQUEST_CONFLICT'; END IF;
   RETURN cached.result;
 ELSIF operation='state' THEN
   SELECT * INTO state FROM relief.kb_state WHERE singleton;
   RETURN jsonb_build_object('epoch',state.epoch,'activeReleaseId',state.active_release_id);
 ELSIF operation='list' THEN
   RETURN (WITH page AS (SELECT * FROM relief.dataset_items i WHERE (data->>'kind' IS NULL OR i.kind=data->>'kind')
     AND (data->>'cursor' IS NULL OR i.id<(data->>'cursor')::uuid) AND (data->>'status' IS NULL OR i.status=data->>'status')
     AND (data->>'disasterId' IS NULL OR i.metadata->'disasterIds' @> jsonb_build_array(data->>'disasterId') OR i.metadata->>'disasterId'=data->>'disasterId')
     ORDER BY i.id DESC LIMIT 26),shown AS(SELECT * FROM page ORDER BY id DESC LIMIT 25)
     SELECT jsonb_build_object('items',COALESCE((SELECT jsonb_agg(relief.dataset_item_json(shown) ORDER BY id DESC) FROM shown),'[]'),
      'nextCursor',CASE WHEN (SELECT count(*) FROM page)>25 THEN (SELECT id FROM shown ORDER BY id LIMIT 1) ELSE NULL END));
 ELSIF operation IN ('get','history','artifact','original') THEN
   SELECT * INTO item FROM relief.dataset_items WHERE id=(data->>'id')::uuid;
   IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
   IF operation='get' THEN RETURN relief.dataset_item_json(item); END IF;
   IF operation='history' THEN RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('item',snapshot,'actorId',actor_id,'occurredAt',occurred_at,'reason',COALESCE((SELECT a.reason FROM relief.dataset_audit a WHERE a.item_id=r.item_id AND a.revision=r.revision ORDER BY id DESC LIMIT 1),'')) ORDER BY revision DESC) FROM (SELECT * FROM relief.dataset_revisions WHERE item_id=item.id ORDER BY revision DESC LIMIT 25) r),'[]'); END IF;
   SELECT * INTO art FROM relief.dataset_artifacts WHERE id=item.artifact_id;
   IF operation='original' AND (art.content->'raw'->>'bytes')::integer=0 THEN RAISE EXCEPTION 'ARTIFACT_UNAVAILABLE'; END IF;
   IF NOT FOUND THEN RAISE EXCEPTION 'ARTIFACT_UNAVAILABLE'; END IF;
   RETURN art.content;
 ELSIF operation='snapshot' THEN
   RETURN (SELECT content FROM relief.dataset_artifacts WHERE item_id=(data->>'id')::uuid AND intake_hash=data->>'hash');
 ELSIF operation='job' THEN
   SELECT * INTO job FROM relief.dataset_jobs WHERE id=(data->>'id')::uuid;
   IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
   RETURN relief.dataset_job_json(job);
 ELSIF operation='build_work' THEN
   SELECT * INTO job FROM relief.dataset_jobs WHERE id=(data->>'id')::uuid;
   IF NOT FOUND OR job.kind<>'build' THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
   RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('chunkId',c.id,'inputHash',c.embedding_input_hash,'input',concat_ws(E'\n',v.title,COALESCE(a.heading,''),COALESCE(v.language,''),c.text),
     'cached',(SELECT e.embedding::text FROM relief.chunks same JOIN relief.chunk_embeddings e ON e.chunk_id=same.id
       WHERE same.embedding_input_hash=c.embedding_input_hash AND e.profile_id=r.embedding_profile_id LIMIT 1)))
     FROM (SELECT rc.chunk_id,rc.release_id FROM relief.release_chunks rc JOIN relief.releases rel ON rel.id=rc.release_id
       WHERE rc.release_id=job.target_release_id AND NOT EXISTS(SELECT 1 FROM relief.chunk_embeddings e WHERE e.chunk_id=rc.chunk_id AND e.profile_id=rel.embedding_profile_id)
       ORDER BY rc.chunk_id LIMIT 5) pending
     JOIN relief.chunks c ON c.id=pending.chunk_id JOIN relief.source_versions v ON v.id=c.source_version_id JOIN relief.releases r ON r.id=pending.release_id
     LEFT JOIN LATERAL(SELECT value->>'heading' AS heading FROM relief.dataset_artifacts saved_artifact,
       jsonb_array_elements(saved_artifact.content->'preparation'->'chunks') WHERE saved_artifact.id=v.dataset_artifact_id AND (value->>'ordinal')::integer=c.ordinal) a ON true),'[]');
 ELSIF operation='catalog' THEN
   SELECT * INTO state FROM relief.kb_state WHERE singleton;
   RETURN jsonb_build_object('disasters',(SELECT jsonb_agg(jsonb_build_object('id',id,'name',name,'slug',slug) ORDER BY name) FROM relief.disasters),
   'sources',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'sourceId',v.source_id,'title',v.title,'disasterIds',ARRAY(SELECT disaster_id FROM relief.source_disasters sd WHERE sd.source_version_id=v.id ORDER BY disaster_id),'authority',v.authority)) FROM (SELECT * FROM relief.source_versions sv WHERE review_state='approved' ORDER BY (EXISTS(SELECT 1 FROM relief.release_sources rs WHERE rs.source_version_id=sv.id AND rs.release_id=state.active_release_id)) DESC,reviewed_at DESC LIMIT 300) v),'[]'),
   'activeSources',COALESCE((SELECT jsonb_agg(source_version_id) FROM relief.release_sources WHERE release_id=state.active_release_id),'[]'),
   'records',COALESCE((SELECT jsonb_agg(row) FROM (
 SELECT id,campaign_id AS "logicalId",'campaign' AS kind,campaign_name AS title FROM relief.campaign_versions cv WHERE cv.state='approved'
 UNION ALL SELECT id,warning_id,'warning',title FROM relief.warning_versions wv WHERE wv.state='approved' LIMIT 200) row),'[]'),
   'campaigns',COALESCE((SELECT jsonb_agg(campaign_version_id) FROM relief.release_campaigns WHERE release_id=state.active_release_id),'[]'),
   'warnings',COALESCE((SELECT jsonb_agg(warning_version_id) FROM relief.release_warnings WHERE release_id=state.active_release_id),'[]'),
   'organizations',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'name',display_name)) FROM relief.organizations),'[]'),
   'needs',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'slug',slug,'label',label)) FROM relief.needs),'[]'),
   'jobs',COALESCE((SELECT jsonb_agg(relief.dataset_job_json(j) ORDER BY created_at DESC) FROM (SELECT * FROM relief.dataset_jobs ORDER BY created_at DESC LIMIT 25) j),'[]'));
 ELSIF operation='evidence' THEN
   RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'text',c.text,'locator',c.locator) ORDER BY c.ordinal)
     FROM relief.chunks c JOIN relief.source_versions v ON v.id=c.source_version_id
     WHERE v.id=(data->>'id')::uuid AND v.review_state='approved'),'[]');
 END IF;
 PERFORM 1 FROM relief.kb_state WHERE singleton FOR UPDATE;
 key:=(data->>'requestId')::uuid; IF key IS NULL THEN RAISE EXCEPTION 'REQUEST_ID_REQUIRED'; END IF;
 digest:=relief.dataset_hash(data-'leaseToken'-'normalizedHostname'-'clientHash');
 SELECT * INTO cached FROM relief.dataset_operations WHERE request_id=key;
 IF FOUND THEN
   IF operation='claim' AND cached.actor_id=actor AND cached.action IN ('complete','fail') AND cached.result->>'id'=data->>'id' THEN RETURN jsonb_build_object('job',cached.result); END IF;
   IF cached.actor_id<>actor OR cached.action<>operation OR cached.payload_hash<>digest THEN RAISE EXCEPTION 'REQUEST_CONFLICT'; END IF;
   RETURN cached.result;
 END IF;
 SELECT * INTO state FROM relief.kb_state WHERE singleton;
 IF operation='create' THEN
   IF (SELECT count(*) FROM relief.dataset_items WHERE status<>'archived')>=300 THEN RAISE EXCEPTION 'DATASET_CAPACITY'; END IF;
   INSERT INTO relief.dataset_items(kind,metadata,created_by) VALUES(data->>'kind',data->'metadata',actor) RETURNING * INTO item;
   result:=relief.dataset_item_json(item);
 ELSIF operation IN ('edit','review','url_review') THEN
   SELECT * INTO item FROM relief.dataset_items WHERE id=(data->>'id')::uuid FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
   IF item.revision<>(data->>'expectedRevision')::integer THEN RAISE EXCEPTION 'REVISION_CHANGED'; END IF;
   IF operation='edit' THEN
     IF (item.kind='source' AND NOT data->'metadata' ? 'disasterIds') OR (item.kind='record' AND NOT data->'metadata' ? 'kind') OR (item.kind='url' AND NOT data->'metadata' ? 'url') THEN RAISE EXCEPTION 'INVALID_STATE'; END IF;
     UPDATE relief.dataset_items SET metadata=data->'metadata',revision=revision+1,status=CASE WHEN artifact_id IS NULL THEN 'draft' ELSE 'awaiting_review' END,updated_at=now() WHERE id=item.id RETURNING * INTO item;
   ELSE
     IF data->>'expectedHash'<>relief.dataset_item_json(item)->>'hash' THEN RAISE EXCEPTION 'REVISION_CHANGED'; END IF;
     IF item.kind='url' AND role_name<>'admin' THEN RAISE EXCEPTION 'FORBIDDEN'; END IF;
     IF data->>'decision' IN ('reject','archive','revoke','renew') THEN
       UPDATE relief.dataset_items SET status=CASE data->>'decision' WHEN 'reject' THEN 'rejected' WHEN 'archive' THEN 'archived' WHEN 'revoke' THEN 'draft' ELSE 'awaiting_review' END,
         revision=revision+1,updated_at=now() WHERE id=item.id RETURNING * INTO item;
     ELSIF item.status NOT IN ('awaiting_review','draft','rejected') THEN RAISE EXCEPTION 'INVALID_STATE';
     ELSIF item.kind='source' THEN
       SELECT * INTO art FROM relief.dataset_artifacts WHERE id=item.artifact_id;
       IF NOT FOUND OR jsonb_array_length(art.content->'preparation'->'chunks')=0 THEN RAISE EXCEPTION 'ARTIFACT_UNAVAILABLE'; END IF;
       IF jsonb_array_length(art.content->'preparation'->'flags')>0 AND COALESCE((data->>'acknowledgeWarnings')::boolean,false)=false THEN RAISE EXCEPTION 'REVIEW_WARNINGS'; END IF;
       source_meta:=item.metadata;reviewed:=clock_timestamp();
       tags:=ARRAY(SELECT value::uuid FROM jsonb_array_elements_text(source_meta->'disasterIds') ORDER BY value);
       IF cardinality(tags) NOT BETWEEN 1 AND 2 THEN RAISE EXCEPTION 'INVALID_DISASTER'; END IF;
       INSERT INTO relief.sources(id,manifest_id,canonical_url,method) VALUES(item.id,item.id::text,source_meta->>'provenanceUrl',CASE WHEN art.content->'raw'->>'mime'='text/html' THEN 'web' ELSE 'file' END) ON CONFLICT(id) DO NOTHING;
       INSERT INTO relief.source_versions(source_id,content_hash,extraction_version,cleaned_text,title,publisher,language,publication_date,retrieved_at,review_state,reviewed_by,reviewed_at,provenance_url,authority,disaster_tags,dataset_artifact_id,artifact_hash)
       VALUES(item.id,art.content->'raw'->>'hash',art.content->>'extractorVersion',
         (SELECT string_agg(v->>'text',E'\n\n' ORDER BY ord) FROM jsonb_array_elements(art.content->'preparation'->'blocks') WITH ORDINALITY x(v,ord)),
         source_meta->>'title',source_meta->>'publisher',source_meta->>'language',(source_meta->>'publicationDate')::date,(art.content->'document'->>'retrievedAt')::timestamptz,
         'approved',actor,reviewed,source_meta->>'provenanceUrl',source_meta->>'authority',tags,art.id,
         relief.source_identity(item.id,art.content->'raw'->>'hash',art.content->>'extractorVersion',(SELECT string_agg(v->>'text',E'\n\n' ORDER BY ord) FROM jsonb_array_elements(art.content->'preparation'->'blocks') WITH ORDINALITY x(v,ord)),source_meta->>'title',source_meta->>'publisher',source_meta->>'language',(source_meta->>'publicationDate')::date,actor,reviewed,source_meta->>'provenanceUrl',source_meta->>'authority',tags)) RETURNING id INTO version;
       INSERT INTO relief.source_disasters SELECT version,unnest(tags);
       FOR chunk IN SELECT value FROM jsonb_array_elements(art.content->'preparation'->'chunks') LOOP
         locator:=left(COALESCE('Page '||(chunk->>'page')||' / ','')||COALESCE(chunk->>'heading','Passage '||((chunk->>'ordinal')::integer+1)),500);
         INSERT INTO relief.chunks(source_version_id,chunker_version,ordinal,text,text_hash,locator,embedding_input_hash)
           VALUES(version,art.content->'preparation'->>'preprocessingVersion',(chunk->>'ordinal')::integer,chunk->>'text',chunk->>'textHash',locator,
           encode(sha256(convert_to(concat_ws(E'\n',source_meta->>'title',COALESCE(chunk->>'heading',''),COALESCE(source_meta->>'language',''),chunk->>'text'),'UTF8')),'hex'));
       END LOOP;
       UPDATE relief.dataset_items SET approved_version_id=version,status='approved',revision=revision+1,updated_at=now() WHERE id=item.id RETURNING * INTO item;
     ELSIF item.kind='url' THEN
       UPDATE relief.dataset_items SET status='approved',revision=revision+1,updated_at=now() WHERE id=item.id RETURNING * INTO item;
     ELSE
       -- Evidence text is selected by approved chunk identity, never client prose.
       record:=item.metadata;version:=gen_random_uuid();
       FOR evidence IN SELECT value FROM jsonb_array_elements(record->'evidence') LOOP
         IF NOT EXISTS(SELECT 1 FROM relief.chunks c JOIN relief.source_versions v ON v.id=c.source_version_id JOIN relief.source_disasters sd ON sd.source_version_id=v.id
           WHERE c.id=(evidence->>'chunkId')::uuid AND v.id=(evidence->>'sourceVersionId')::uuid AND v.review_state='approved' AND sd.disaster_id=(record->>'disasterId')::uuid
           AND (record->>'kind'<>'campaign' OR evidence->>'fieldKey'<>'channel' OR v.authority='primary')) THEN RAISE EXCEPTION 'REGISTRY_EVIDENCE_INVALID'; END IF;
       END LOOP;
       IF record->>'kind'='campaign' THEN
         INSERT INTO relief.organizations(id,slug,display_name) VALUES((record->>'organizationId')::uuid,record->>'organizationId',record->>'organizationName') ON CONFLICT(id) DO NOTHING;
         INSERT INTO relief.campaign_versions(id,campaign_id,disaster_id,organization_id,campaign_name,official_channel_url,limitations,effective_from,effective_until,reviewed_at,review_expires_at,state,reviewed_by,match_scope,match_value,normalized_hostname,organization_display_name)
         VALUES(version,(record->>'logicalId')::uuid,(record->>'disasterId')::uuid,(record->>'organizationId')::uuid,record->>'campaignName',record->>'officialChannelUrl',ARRAY(SELECT jsonb_array_elements_text(record->'limitations')),
           (record->>'effectiveFrom')::date,(record->>'effectiveUntil')::date,now(),(record->>'reviewExpiresAt')::timestamptz,'approved',actor,record->>'matchScope',record->>'matchValue',data->>'normalizedHostname',record->>'organizationName');
         FOR chunk IN SELECT value FROM jsonb_array_elements(record->'needs') LOOP
           INSERT INTO relief.needs(id,slug,label) VALUES((chunk->>'id')::uuid,chunk->>'slug',chunk->>'label') ON CONFLICT(id) DO NOTHING;
           INSERT INTO relief.campaign_needs(campaign_version_id,need_id,display_label) VALUES(version,(chunk->>'id')::uuid,chunk->>'label');
         END LOOP;
       ELSE
         IF record->>'supersedes' IS NOT NULL AND NOT EXISTS(SELECT 1 FROM relief.warning_versions WHERE id=(record->>'supersedes')::uuid AND warning_id=(record->>'logicalId')::uuid AND disaster_id=(record->>'disasterId')::uuid) THEN RAISE EXCEPTION 'REGISTRY_EVIDENCE_INVALID'; END IF;
         INSERT INTO relief.warning_versions(id,warning_id,disaster_id,title,match_scope,match_value,normalized_hostname,publication_date,reviewed_by,reviewed_at,retracted,supersedes,state)
         VALUES(version,(record->>'logicalId')::uuid,(record->>'disasterId')::uuid,record->>'title',record->>'matchScope',record->>'matchValue',data->>'normalizedHostname',(record->>'publicationDate')::date,actor,now(),(record->>'retracted')::boolean,(record->>'supersedes')::uuid,'approved');
       END IF;
       FOR evidence IN SELECT value FROM jsonb_array_elements(record->'evidence') LOOP
         INSERT INTO relief.record_evidence(campaign_version_id,warning_version_id,source_version_id,field_key,locator,excerpt)
         SELECT CASE WHEN record->>'kind'='campaign' THEN version END,CASE WHEN record->>'kind'='warning' THEN version END,c.source_version_id,evidence->>'fieldKey',c.locator,c.text FROM relief.chunks c WHERE c.id=(evidence->>'chunkId')::uuid;
       END LOOP;
       UPDATE relief.dataset_items SET approved_version_id=version,status='approved',revision=revision+1,updated_at=now() WHERE id=item.id RETURNING * INTO item;
     END IF;
   END IF;
   result:=relief.dataset_item_json(item);
 ELSIF operation='build' THEN
   IF state.epoch<>(data->>'expectedEpoch')::integer THEN RAISE EXCEPTION 'KB_CHANGED'; END IF;
   slot_owner:=gen_random_uuid();PERFORM relief.dataset_slot_claim('dataset',slot_owner);
   INSERT INTO relief.embedding_profiles(provider,model,dimensions,input_format_version) VALUES('gemini','gemini-embedding-001',768,'title-heading-language-body-v1')
     ON CONFLICT(provider,model,dimensions,input_format_version) DO UPDATE SET model=EXCLUDED.model RETURNING id INTO profile;
   IF jsonb_array_length(data->'sourceVersionIds') NOT BETWEEN 2 AND 100 OR jsonb_array_length(data->'campaignVersionIds')+jsonb_array_length(data->'warningVersionIds')>100 THEN RAISE EXCEPTION 'DATASET_CAPACITY'; END IF;
   IF EXISTS(SELECT 1 FROM relief.source_versions WHERE id IN(SELECT value::uuid FROM jsonb_array_elements_text(data->'sourceVersionIds')) GROUP BY source_id HAVING count(*)>1) THEN RAISE EXCEPTION 'DUPLICATE_SOURCE_VERSION'; END IF;
   INSERT INTO relief.releases(parent_release_id,embedding_profile_id,manifest_hash,created_by) VALUES(state.active_release_id,profile,relief.dataset_hash(data-'requestId'),actor) RETURNING id INTO target;
   INSERT INTO relief.release_sources SELECT target,id FROM relief.source_versions WHERE review_state='approved' AND id IN(SELECT value::uuid FROM jsonb_array_elements_text(data->'sourceVersionIds'));
   IF (SELECT count(*) FROM relief.release_sources WHERE release_id=target)<>jsonb_array_length(data->'sourceVersionIds') THEN RAISE EXCEPTION 'UNAPPROVED_SOURCE'; END IF;
   INSERT INTO relief.release_chunks SELECT target,c.id,c.source_version_id,sd.disaster_id FROM relief.release_sources rs
     JOIN relief.chunks c ON c.source_version_id=rs.source_version_id JOIN relief.source_disasters sd ON sd.source_version_id=c.source_version_id WHERE rs.release_id=target;
   IF (SELECT count(*) FROM relief.release_chunks WHERE release_id=target) NOT BETWEEN 1 AND 2000 OR EXISTS(
     SELECT 1 FROM relief.disasters d WHERE NOT EXISTS(SELECT 1 FROM relief.release_chunks WHERE release_id=target AND disaster_id=d.id)) THEN RAISE EXCEPTION 'RELEASE_INCOMPLETE'; END IF;
   INSERT INTO relief.release_campaigns SELECT target,value::uuid FROM jsonb_array_elements_text(data->'campaignVersionIds');
   INSERT INTO relief.release_warnings SELECT target,value::uuid FROM jsonb_array_elements_text(data->'warningVersionIds');
   IF NOT relief.registry_release_valid(target) THEN RAISE EXCEPTION 'REGISTRY_EVIDENCE_INVALID'; END IF;
   INSERT INTO relief.dataset_jobs(id,kind,payload,status,total,target_release_id,expected_epoch,created_by)
     VALUES(slot_owner,'build',data-'requestId','embedding',(SELECT count(*) FROM relief.release_chunks WHERE release_id=target),target,state.epoch,actor) RETURNING * INTO job;
   result:=relief.dataset_job_json(job);
 ELSIF operation='publish' THEN
   SELECT * INTO job FROM relief.dataset_jobs WHERE id=(data->>'id')::uuid FOR UPDATE;
   IF NOT FOUND OR job.kind<>'build' OR job.status<>'ready' OR data->>'confirmation'<>'PUBLISH' THEN RAISE EXCEPTION 'INVALID_STATE'; END IF;
   IF state.epoch<>job.expected_epoch OR state.epoch<>(data->>'expectedEpoch')::integer THEN RAISE EXCEPTION 'KB_CHANGED'; END IF;
   PERFORM relief.publish_corpus(job.target_release_id,state.epoch,actor);
   UPDATE relief.dataset_jobs SET status='published' WHERE id=job.id RETURNING * INTO job;
   DELETE FROM relief.dataset_build_slot WHERE kind='dataset' AND owner_id=job.id;
   result:=relief.dataset_job_json(job);
 ELSIF operation='intake' THEN
   SELECT * INTO item FROM relief.dataset_items WHERE id=(data->>'sourceId')::uuid FOR UPDATE;
   IF NOT FOUND OR item.kind<>'source' THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
   IF item.revision<>(data->>'expectedRevision')::integer THEN RAISE EXCEPTION 'REVISION_CHANGED'; END IF;
   SELECT * INTO job FROM relief.dataset_jobs WHERE kind='intake' AND item_id=item.id AND payload->>'intakeHash'=data->>'intakeHash' AND status<>'cancelled' ORDER BY created_at DESC LIMIT 1;
   IF NOT FOUND THEN
     INSERT INTO relief.dataset_jobs(kind,item_id,item_revision,payload,created_by) VALUES('intake',item.id,item.revision,data-'requestId',actor) RETURNING * INTO job;
   END IF;
   result:=relief.dataset_job_json(job);
 ELSIF operation IN ('claim','complete','fail','cancel') THEN
   SELECT * INTO job FROM relief.dataset_jobs WHERE id=(data->>'id')::uuid FOR UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'NOT_FOUND'; END IF;
   IF operation='claim' THEN
     IF job.status NOT IN ('queued','extracting','embedding','validating','retryable_failed') THEN RETURN jsonb_build_object('job',relief.dataset_job_json(job)); END IF;
     IF job.retry_at>clock_timestamp() THEN RAISE EXCEPTION 'RETRY_LATER'; END IF;
     IF job.lease_until>clock_timestamp() THEN RAISE EXCEPTION 'JOB_BUSY'; END IF;
     lease:=gen_random_uuid();UPDATE relief.dataset_jobs SET lease_token=lease,lease_until=clock_timestamp()+interval '60 seconds',status=CASE WHEN kind='intake' THEN 'extracting' ELSE 'embedding' END WHERE id=job.id RETURNING * INTO job;
     -- Claims are not completed mutation replays; caller completes/fails under the token.
     RETURN jsonb_build_object('leaseToken',lease,'job',relief.dataset_job_json(job),'payload',job.payload,'itemRevision',job.item_revision,'expectedEpoch',job.expected_epoch);
   ELSIF operation='cancel' THEN
     IF job.status IN ('published','cancelled','failed') THEN RAISE EXCEPTION 'INVALID_STATE'; END IF;
     UPDATE relief.dataset_jobs SET status='cancelled',lease_token=NULL,lease_until=NULL WHERE id=job.id RETURNING * INTO job;
     IF job.target_release_id IS NOT NULL THEN UPDATE relief.releases SET status='failed' WHERE id=job.target_release_id; END IF;
     DELETE FROM relief.dataset_build_slot WHERE kind='dataset' AND owner_id=job.id;
   ELSE
     IF job.lease_token IS DISTINCT FROM (data->>'leaseToken')::uuid OR job.lease_token IS NULL OR job.lease_until<=clock_timestamp() OR job.status IN ('cancelled','failed','published','ready','awaiting_review') THEN RAISE EXCEPTION 'LEASE_EXPIRED'; END IF;
     IF operation='fail' THEN
       IF job.kind='build' THEN job.completed:=relief.dataset_apply_embeddings(job.id,COALESCE(data->'embeddings','[]')); END IF;
       UPDATE relief.dataset_jobs SET status=CASE WHEN COALESCE((data->>'retryable')::boolean,false) THEN 'retryable_failed' ELSE 'failed' END,
         completed=job.completed,error_code=data->>'errorCode',retry_at=(data->>'retryAt')::timestamptz,lease_token=NULL,lease_until=NULL WHERE id=job.id RETURNING * INTO job;
       IF job.status='failed' THEN UPDATE relief.releases SET status='failed' WHERE id=job.target_release_id; DELETE FROM relief.dataset_build_slot WHERE kind='dataset' AND owner_id=job.id; END IF;
     ELSIF job.kind='intake' THEN
       SELECT * INTO item FROM relief.dataset_items WHERE id=job.item_id FOR UPDATE;
       IF item.revision<>job.item_revision THEN RAISE EXCEPTION 'REVISION_CHANGED'; END IF;
       IF job.payload ? 'approvedUrlId' AND NOT EXISTS(SELECT 1 FROM relief.dataset_items u WHERE u.id=(job.payload->>'approvedUrlId')::uuid AND u.status='approved' AND u.revision=(job.payload->>'urlRevision')::integer) THEN RAISE EXCEPTION 'URL_APPROVAL_CHANGED'; END IF;
       INSERT INTO relief.dataset_artifacts(item_id,intake_hash,content) VALUES(item.id,data->>'semanticHash',data->'artifact') ON CONFLICT(item_id,intake_hash) DO NOTHING;
       SELECT * INTO art FROM relief.dataset_artifacts WHERE item_id=item.id AND intake_hash=data->>'semanticHash';
       IF item.artifact_id IS DISTINCT FROM art.id THEN
         UPDATE relief.dataset_items SET artifact_id=art.id,revision=revision+1,status='awaiting_review',updated_at=now() WHERE id=item.id RETURNING * INTO item;
       END IF;
       UPDATE relief.dataset_jobs SET status='awaiting_review',completed=1,total=1,lease_token=NULL,lease_until=NULL WHERE id=job.id RETURNING * INTO job;
     ELSE
       IF job.expected_epoch<>state.epoch THEN RAISE EXCEPTION 'KB_CHANGED'; END IF;
       job.completed:=relief.dataset_apply_embeddings(job.id,COALESCE(data->'embeddings','[]'));
       IF job.completed=job.total THEN
         IF NOT relief.recovery_release_valid(job.target_release_id) THEN RAISE EXCEPTION 'RELEASE_INCOMPLETE'; END IF;
         UPDATE relief.releases SET status='ready' WHERE id=job.target_release_id;
         UPDATE relief.dataset_jobs SET status='ready',completed=job.completed,lease_token=NULL,lease_until=NULL,error_code=NULL,retry_at=NULL WHERE id=job.id RETURNING * INTO job;
       ELSE
         UPDATE relief.dataset_jobs SET status='embedding',completed=job.completed,lease_token=NULL,lease_until=NULL,error_code=NULL,retry_at=NULL WHERE id=job.id RETURNING * INTO job;
       END IF;
     END IF;
   END IF;
   result:=relief.dataset_job_json(job);
 ELSE RAISE EXCEPTION 'INVALID_DATASET_OPERATION';
 END IF;
 IF item.id IS NOT NULL AND operation IN ('create','edit','review','url_review','complete') THEN
   INSERT INTO relief.dataset_revisions VALUES(item.id,item.revision,relief.dataset_item_json(item),actor,now()) ON CONFLICT DO NOTHING;
 END IF;
 INSERT INTO relief.dataset_audit(actor_id,action,item_id,revision,request_id,job_id,target_release_id,epoch_before,epoch_after,reason) VALUES(actor,operation,item.id,item.revision,key,job.id,job.target_release_id,state.epoch,(SELECT epoch FROM relief.kb_state WHERE singleton),COALESCE(data->>'reason',''));
 INSERT INTO relief.dataset_operations VALUES(key,actor,operation,digest,result,now(),data->>'clientHash');
 RETURN result;
END $$;

ALTER FUNCTION relief.recovery_command(text,uuid,jsonb) RENAME TO recovery_registry_command_v7;
CREATE FUNCTION relief.recovery_command(operation text,actor uuid,data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,relief AS $$
DECLARE result jsonb; owner uuid;
BEGIN
 IF operation='reload' THEN
   PERFORM 1 FROM relief.kb_state WHERE singleton FOR UPDATE;
   DELETE FROM relief.dataset_build_slot WHERE kind='cli' AND expires_at<clock_timestamp();
   IF EXISTS(SELECT 1 FROM relief.dataset_build_slot WHERE kind<>'recovery') THEN RAISE EXCEPTION 'JOB_IN_PROGRESS' USING ERRCODE='P0011'; END IF;
 END IF;
 result:=relief.recovery_registry_command_v7(operation,actor,data);
 owner:=(result->'job'->>'id')::uuid;
 IF operation='reload' AND result->'job'->>'status' IN ('building','ready') THEN
   INSERT INTO relief.dataset_build_slot VALUES(true,'recovery',owner,NULL) ON CONFLICT DO NOTHING;
 ELSIF result->'job'->>'status' IN ('cancelled','failed','published') THEN
   DELETE FROM relief.dataset_build_slot WHERE kind='recovery' AND owner_id=owner;
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION relief.recovery_registry_command_v7(text,uuid,jsonb),relief.recovery_command(text,uuid,jsonb) FROM PUBLIC;
DO $$BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN GRANT EXECUTE ON FUNCTION relief.recovery_command(text,uuid,jsonb) TO reliefcheck_app; END IF; END$$;

CREATE OR REPLACE VIEW relief.published_chunks AS
SELECT rc.release_id, rc.disaster_id, c.id AS chunk_id, v.id AS source_version_id,
       c.text, c.locator, c.ordinal, c.search_vector, v.title, v.provenance_url AS source_url,
       to_char(v.publication_date, 'YYYY-MM-DD') AS publication_date, v.reviewed_at,
       v.review_state, a.profile_id, e.embedding
FROM relief.active_corpus a
JOIN relief.release_chunks rc ON rc.release_id = a.release_id
JOIN relief.chunks c ON c.id = rc.chunk_id
JOIN relief.source_versions v ON v.id = rc.source_version_id AND v.review_state = 'approved'
JOIN relief.sources s ON s.id = v.source_id
LEFT JOIN relief.chunk_embeddings e ON e.chunk_id = c.id AND e.profile_id = a.profile_id;


CREATE OR REPLACE VIEW relief.published_registry AS
WITH records AS (
 SELECT c.id,c.disaster_id,'campaign'::text AS kind,c.campaign_name AS title,COALESCE(c.organization_display_name,o.display_name) AS organization_name,
 c.match_scope,c.match_value,c.normalized_hostname,c.official_channel_url,NULL::date AS publication_date,
 c.reviewed_at,c.review_expires_at,c.effective_from,c.effective_until,false AS retracted,rc.release_id
 FROM relief.campaign_versions c JOIN relief.organizations o ON o.id=c.organization_id
 JOIN relief.release_campaigns rc ON rc.campaign_version_id=c.id
 WHERE c.state='approved' AND c.match_scope IS NOT NULL
 UNION ALL
 SELECT w.id,w.disaster_id,'warning',w.title,NULL,w.match_scope,w.match_value,w.normalized_hostname,NULL,
 w.publication_date,w.reviewed_at,NULL,NULL,NULL,w.retracted,rw.release_id
 FROM relief.warning_versions w JOIN relief.release_warnings rw ON rw.warning_version_id=w.id WHERE w.state='approved'
)
SELECT r.*,ac.epoch,ev.evidence
FROM records r JOIN relief.active_corpus ac ON ac.release_id=r.release_id
JOIN LATERAL (
 SELECT jsonb_agg(jsonb_build_object('citation',jsonb_build_object(
   'id','R-'||e.id,'sourceVersionId',sv.id,'title',sv.title,'sourceUrl',sv.provenance_url,
   'publicationDate',sv.publication_date,'reviewedAt',sv.reviewed_at,'locator',e.locator,'excerpt',e.excerpt),
   'sourceReviewState',sv.review_state,'memberReleaseId',r.release_id,'sourceDisasterIds',jsonb_build_array(r.disaster_id))
   ORDER BY e.id) AS evidence
 FROM relief.record_evidence e JOIN relief.source_versions sv ON sv.id=e.source_version_id AND sv.review_state='approved'
 JOIN relief.sources s ON s.id=sv.source_id
 JOIN relief.release_sources rs ON rs.source_version_id=sv.id AND rs.release_id=r.release_id
 JOIN relief.source_disasters sd ON sd.source_version_id=sv.id AND sd.disaster_id=r.disaster_id
 WHERE (e.campaign_version_id=r.id OR e.warning_version_id=r.id)
) ev ON ev.evidence IS NOT NULL;


CREATE OR REPLACE VIEW relief.published_campaigns AS
SELECT c.id AS campaign_version_id,c.organization_id,o.slug AS organization_slug,COALESCE(c.organization_display_name,o.display_name) AS organization_name,
 c.campaign_name,c.disaster_id,c.official_channel_url,c.limitations,c.reviewed_at,c.review_expires_at,
 relief.campaign_current(c.reviewed_at,c.review_expires_at,c.effective_from,c.effective_until,statement_timestamp()) AS current,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('id',n.id,'slug',n.slug,'label',COALESCE(cn.display_label,n.label)) ORDER BY n.id)
 FROM relief.campaign_needs cn JOIN relief.needs n ON n.id=cn.need_id WHERE cn.campaign_version_id=c.id),'[]') AS needs,
 COALESCE((SELECT array_agg(need_id) FROM relief.campaign_needs WHERE campaign_version_id=c.id),'{}') AS need_ids,
 ev.source_version_id,ev.source_title,ev.source_url,ev.publication_date,ev.evidence,
 c.effective_from,c.effective_until,rc.release_id,ac.epoch
FROM relief.campaign_versions c JOIN relief.organizations o ON o.id=c.organization_id
JOIN relief.release_campaigns rc ON rc.campaign_version_id=c.id JOIN relief.active_corpus ac ON ac.release_id=rc.release_id
JOIN LATERAL (
 SELECT (array_agg(sv.id ORDER BY e.id))[1] AS source_version_id,
 (array_agg(sv.title ORDER BY e.id))[1] AS source_title,(array_agg(sv.provenance_url ORDER BY e.id))[1] AS source_url,
 (array_agg(sv.publication_date ORDER BY e.id))[1] AS publication_date,
 jsonb_agg(jsonb_build_object('citationId','R-'||e.id,'fieldKey',e.field_key,'locator',e.locator,'excerpt',e.excerpt,
 'sourceVersionId',sv.id,'sourceTitle',sv.title,'sourceUrl',sv.provenance_url,'publicationDate',sv.publication_date,
 'sourceReviewedAt',sv.reviewed_at) ORDER BY e.id) AS evidence
 FROM relief.record_evidence e JOIN relief.source_versions sv ON sv.id=e.source_version_id AND sv.review_state='approved'
 JOIN relief.sources s ON s.id=sv.source_id
 JOIN relief.release_sources rs ON rs.source_version_id=sv.id AND rs.release_id=rc.release_id
 JOIN relief.source_disasters sd ON sd.source_version_id=sv.id AND sd.disaster_id=c.disaster_id
 WHERE e.campaign_version_id=c.id
) ev ON ev.evidence IS NOT NULL WHERE c.state='approved';


-- Capability lookup is safe before any new dataset API is enabled.
CREATE FUNCTION relief.dataset_api_version() RETURNS integer LANGUAGE sql IMMUTABLE AS $$SELECT 8$$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['dataset_items','dataset_artifacts','dataset_revisions','dataset_jobs','dataset_operations','dataset_audit','dataset_build_slot'] LOOP
 EXECUTE format('ALTER TABLE relief.%I ENABLE ROW LEVEL SECURITY',t);EXECUTE format('REVOKE ALL ON relief.%I FROM PUBLIC',t);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION relief.dataset_command(text,uuid,jsonb),relief.dataset_item_json(relief.dataset_items),relief.dataset_job_json(relief.dataset_jobs),relief.dataset_slot_claim(text,uuid) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN GRANT EXECUTE ON FUNCTION relief.dataset_command(text,uuid,jsonb) TO reliefcheck_app; END IF; END $$;
COMMIT;
