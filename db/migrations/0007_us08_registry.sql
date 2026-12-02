-- Additive US08 integration. Apply only as migration owner after backup/review.
BEGIN;
ALTER TABLE relief.campaign_versions
  ADD COLUMN campaign_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN reviewed_by uuid REFERENCES relief.staff_roles(user_id),
  ADD COLUMN match_scope text CHECK (match_scope IN ('host','exact_url')),
  ADD COLUMN match_value text CHECK (char_length(match_value) BETWEEN 1 AND 4000),
  ADD COLUMN normalized_hostname text CHECK (char_length(normalized_hostname) BETWEEN 1 AND 253),
  ADD CONSTRAINT complete_match_rule CHECK (num_nonnulls(match_scope,match_value,normalized_hostname) IN (0,3));
CREATE TABLE relief.warning_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), warning_id uuid NOT NULL,
  disaster_id uuid NOT NULL REFERENCES relief.disasters,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 500),
  match_scope text NOT NULL CHECK (match_scope IN ('host','exact_url')),
  match_value text NOT NULL CHECK (char_length(match_value) BETWEEN 1 AND 4000),
  normalized_hostname text NOT NULL CHECK (char_length(normalized_hostname) BETWEEN 1 AND 253),
  publication_date date, reviewed_by uuid NOT NULL REFERENCES relief.staff_roles(user_id),
  reviewed_at timestamptz NOT NULL, retracted boolean NOT NULL DEFAULT false,
  supersedes uuid REFERENCES relief.warning_versions,
  state text NOT NULL CHECK (state IN ('approved','withdrawn'))
);
CREATE TABLE relief.release_warnings (
  release_id uuid NOT NULL REFERENCES relief.releases,
  warning_version_id uuid NOT NULL REFERENCES relief.warning_versions,
  PRIMARY KEY(release_id,warning_version_id)
);
ALTER TABLE relief.record_evidence DROP CONSTRAINT record_evidence_pkey,
  ALTER COLUMN campaign_version_id DROP NOT NULL,
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  ADD COLUMN warning_version_id uuid REFERENCES relief.warning_versions,
  ADD CONSTRAINT one_record CHECK (num_nonnulls(campaign_version_id,warning_version_id)=1);
CREATE UNIQUE INDEX campaign_evidence_unique ON relief.record_evidence
  (campaign_version_id,source_version_id,field_key,locator) WHERE campaign_version_id IS NOT NULL;
CREATE UNIQUE INDEX warning_evidence_unique ON relief.record_evidence
  (warning_version_id,source_version_id,field_key,locator) WHERE warning_version_id IS NOT NULL;

-- These functions deliberately accept a captured timestamp; SQL and TS boundary fixtures agree.
CREATE FUNCTION relief.campaign_current(reviewed timestamptz, expires timestamptz, starts date, ends date, at_time timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog AS $$
 SELECT reviewed<=at_time AND at_time<LEAST(expires,reviewed+interval '720 hours')
 AND (starts IS NULL OR at_time >= starts::timestamp AT TIME ZONE 'UTC')
 AND (ends IS NULL OR at_time < (ends+1)::timestamp AT TIME ZONE 'UTC')
$$;

CREATE VIEW relief.published_registry AS
WITH records AS (
 SELECT c.id,c.disaster_id,'campaign'::text AS kind,c.campaign_name AS title,o.display_name AS organization_name,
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
   'id','R-'||e.id,'sourceVersionId',sv.id,'title',sv.title,'sourceUrl',s.canonical_url,
   'publicationDate',sv.publication_date,'reviewedAt',sv.reviewed_at,'locator',e.locator,'excerpt',e.excerpt),
   'sourceReviewState',sv.review_state,'memberReleaseId',r.release_id,'sourceDisasterIds',jsonb_build_array(r.disaster_id))
   ORDER BY e.id) AS evidence
 FROM relief.record_evidence e JOIN relief.source_versions sv ON sv.id=e.source_version_id AND sv.review_state='approved'
 JOIN relief.sources s ON s.id=sv.source_id
 JOIN relief.release_sources rs ON rs.source_version_id=sv.id AND rs.release_id=r.release_id
 JOIN relief.source_disasters sd ON sd.source_version_id=sv.id AND sd.disaster_id=r.disaster_id
 WHERE (e.campaign_version_id=r.id OR e.warning_version_id=r.id)
) ev ON ev.evidence IS NOT NULL;

DROP VIEW relief.published_campaigns;
CREATE VIEW relief.published_campaigns AS
SELECT c.id AS campaign_version_id,c.organization_id,o.slug AS organization_slug,o.display_name AS organization_name,
 c.campaign_name,c.disaster_id,c.official_channel_url,c.limitations,c.reviewed_at,c.review_expires_at,
 relief.campaign_current(c.reviewed_at,c.review_expires_at,c.effective_from,c.effective_until,statement_timestamp()) AS current,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('id',n.id,'slug',n.slug,'label',n.label) ORDER BY n.id)
 FROM relief.campaign_needs cn JOIN relief.needs n ON n.id=cn.need_id WHERE cn.campaign_version_id=c.id),'[]') AS needs,
 COALESCE((SELECT array_agg(need_id) FROM relief.campaign_needs WHERE campaign_version_id=c.id),'{}') AS need_ids,
 ev.source_version_id,ev.source_title,ev.source_url,ev.publication_date,ev.evidence,
 c.effective_from,c.effective_until,rc.release_id,ac.epoch
FROM relief.campaign_versions c JOIN relief.organizations o ON o.id=c.organization_id
JOIN relief.release_campaigns rc ON rc.campaign_version_id=c.id JOIN relief.active_corpus ac ON ac.release_id=rc.release_id
JOIN LATERAL (
 SELECT (array_agg(sv.id ORDER BY e.id))[1] AS source_version_id,
 (array_agg(sv.title ORDER BY e.id))[1] AS source_title,(array_agg(s.canonical_url ORDER BY e.id))[1] AS source_url,
 (array_agg(sv.publication_date ORDER BY e.id))[1] AS publication_date,
 jsonb_agg(jsonb_build_object('citationId','R-'||e.id,'fieldKey',e.field_key,'locator',e.locator,'excerpt',e.excerpt,
 'sourceVersionId',sv.id,'sourceTitle',sv.title,'sourceUrl',s.canonical_url,'publicationDate',sv.publication_date,
 'sourceReviewedAt',sv.reviewed_at) ORDER BY e.id) AS evidence
 FROM relief.record_evidence e JOIN relief.source_versions sv ON sv.id=e.source_version_id AND sv.review_state='approved'
 JOIN relief.sources s ON s.id=sv.source_id
 JOIN relief.release_sources rs ON rs.source_version_id=sv.id AND rs.release_id=rc.release_id
 JOIN relief.source_disasters sd ON sd.source_version_id=sv.id AND sd.disaster_id=c.disaster_id
 WHERE e.campaign_version_id=c.id
) ev ON ev.evidence IS NOT NULL WHERE c.state='approved';

CREATE FUNCTION relief.registry_release_valid(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,relief AS $$
 WITH records AS (
 SELECT c.id,c.disaster_id,c.state,c.reviewed_by,c.reviewed_at,'campaign' AS kind
 FROM relief.release_campaigns rc JOIN relief.campaign_versions c ON c.id=rc.campaign_version_id WHERE rc.release_id=target
 UNION ALL SELECT w.id,w.disaster_id,w.state,w.reviewed_by,w.reviewed_at,'warning'
 FROM relief.release_warnings rw JOIN relief.warning_versions w ON w.id=rw.warning_version_id WHERE rw.release_id=target
 ) SELECT (SELECT count(*) FROM records)<=100
 AND NOT EXISTS(SELECT 1 FROM relief.release_campaigns rc JOIN relief.campaign_versions c ON c.id=rc.campaign_version_id
   WHERE rc.release_id=target GROUP BY c.campaign_id HAVING count(*)>1)
 AND NOT EXISTS(SELECT 1 FROM relief.release_warnings rw JOIN relief.warning_versions w ON w.id=rw.warning_version_id
   WHERE rw.release_id=target GROUP BY w.warning_id HAVING count(*)>1)
 AND NOT EXISTS (
 SELECT 1 FROM records r WHERE r.state<>'approved' OR r.reviewed_by IS NULL OR r.reviewed_at>statement_timestamp()
 OR NOT EXISTS(SELECT 1 FROM relief.staff_roles WHERE user_id=r.reviewed_by)
 OR NOT EXISTS(SELECT 1 FROM relief.record_evidence e WHERE e.campaign_version_id=r.id OR e.warning_version_id=r.id)
 OR EXISTS(SELECT 1 FROM unnest(CASE WHEN r.kind='campaign' THEN ARRAY['identity','channel'] ELSE ARRAY['warning','match'] END) field
   WHERE NOT EXISTS(SELECT 1 FROM relief.record_evidence e WHERE (e.campaign_version_id=r.id OR e.warning_version_id=r.id) AND e.field_key=field))
 OR (SELECT count(*) FROM relief.record_evidence e WHERE e.campaign_version_id=r.id OR e.warning_version_id=r.id)>6
 OR EXISTS(SELECT 1 FROM relief.record_evidence e LEFT JOIN relief.source_versions sv ON sv.id=e.source_version_id
 WHERE (e.campaign_version_id=r.id OR e.warning_version_id=r.id) AND (sv.review_state<>'approved' OR strpos(sv.cleaned_text,e.excerpt)=0
 OR NOT EXISTS(SELECT 1 FROM relief.release_sources rs WHERE rs.release_id=target AND rs.source_version_id=sv.id)
 OR NOT EXISTS(SELECT 1 FROM relief.source_disasters sd WHERE sd.source_version_id=sv.id AND sd.disaster_id=r.disaster_id)))
 )
$$;

-- Existing source validator remains the common foundation for CLI and recovery.
ALTER FUNCTION relief.publish_corpus(uuid,integer,uuid) RENAME TO publish_sources_v2;
CREATE FUNCTION relief.publish_corpus(target uuid,expected_epoch integer,actor uuid) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,relief AS $$
BEGIN
 PERFORM 1 FROM relief.kb_state WHERE singleton FOR UPDATE;
 IF NOT relief.registry_release_valid(target) THEN RAISE EXCEPTION 'REGISTRY_EVIDENCE_INVALID'; END IF;
 RETURN relief.publish_sources_v2(target,expected_epoch,actor);
END $$;
ALTER FUNCTION relief.recovery_release_valid(uuid) RENAME TO recovery_sources_valid_v5;
CREATE FUNCTION relief.recovery_release_valid(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,relief AS $$
 SELECT relief.recovery_sources_valid_v5(target) AND relief.registry_release_valid(target)
$$;

CREATE OR REPLACE FUNCTION relief.recovery_job_json(j relief.recovery_jobs) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,relief AS $$
 SELECT jsonb_build_object('id',j.id,'sourceReleaseId',j.source_release_id,'targetReleaseId',j.target_release_id,
 'expectedEpoch',j.expected_epoch,'status',j.status,'completed',j.completed,'total',j.total,
 'errorCode',j.error_code,'createdAt',j.created_at,
 'registryCompleted',(SELECT count(*) FROM relief.release_campaigns WHERE release_id=j.target_release_id)+
   (SELECT count(*) FROM relief.release_warnings WHERE release_id=j.target_release_id),
 'registryTotal',(SELECT count(*) FROM relief.release_campaigns WHERE release_id=j.source_release_id)+
   (SELECT count(*) FROM relief.release_warnings WHERE release_id=j.source_release_id))
$$;

-- At most 100 registry memberships: copy this bounded batch atomically with job creation.
-- Chunk work keeps its existing durable cursor, lease fencing and 100-row advance limit.
ALTER FUNCTION relief.recovery_command(text,uuid,jsonb) RENAME TO recovery_sources_command_v5;
CREATE FUNCTION relief.recovery_command(operation text,actor uuid,data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,relief AS $$
DECLARE result jsonb; target uuid; source uuid;
BEGIN
 result:=relief.recovery_sources_command_v5(operation,actor,data);
 IF operation='reload' THEN
   target:=(result->'job'->>'targetReleaseId')::uuid;
   source:=(result->'job'->>'sourceReleaseId')::uuid;
   INSERT INTO relief.release_campaigns SELECT target,campaign_version_id FROM relief.release_campaigns s
   WHERE release_id=source AND NOT EXISTS(SELECT 1 FROM relief.release_campaigns t WHERE t.release_id=target AND t.campaign_version_id=s.campaign_version_id);
   INSERT INTO relief.release_warnings SELECT target,warning_version_id FROM relief.release_warnings s
   WHERE release_id=source AND NOT EXISTS(SELECT 1 FROM relief.release_warnings t WHERE t.release_id=target AND t.warning_version_id=s.warning_version_id);
   result:=jsonb_set(result,'{job}',(SELECT relief.recovery_job_json(j) FROM relief.recovery_jobs j WHERE j.target_release_id=target));
 END IF;
 RETURN result;
END $$;

CREATE FUNCTION relief.guard_registry() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,relief AS $$
DECLARE v jsonb; old_v jsonb; frozen boolean;
BEGIN
 IF TG_OP='UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
 -- Serialize integrity-changing writes with publication and epoch transitions.
 PERFORM 1 FROM relief.kb_state WHERE singleton FOR UPDATE;
 v:=CASE WHEN TG_OP='DELETE' THEN to_jsonb(OLD) ELSE to_jsonb(NEW) END;
 old_v:=CASE WHEN TG_OP='INSERT' THEN v ELSE to_jsonb(OLD) END;
 IF TG_TABLE_NAME IN ('sources','source_disasters') THEN
   IF TG_OP='INSERT' AND TG_TABLE_NAME='source_disasters' AND EXISTS(
     SELECT 1 FROM relief.source_disasters WHERE source_version_id=(v->>'source_version_id')::uuid AND disaster_id=(v->>'disaster_id')::uuid
   ) THEN RETURN NEW; END IF;
   SELECT EXISTS(SELECT 1 FROM relief.source_versions sv JOIN relief.release_sources rs ON rs.source_version_id=sv.id
     JOIN relief.releases r ON r.id=rs.release_id WHERE r.status IN ('ready','published','retired') AND
     ((TG_TABLE_NAME='sources' AND sv.source_id IN ((v->>'id')::uuid,(old_v->>'id')::uuid)) OR
      sv.id IN ((v->>'source_version_id')::uuid,(old_v->>'source_version_id')::uuid))) INTO frozen;
 ELSIF TG_TABLE_NAME IN ('release_campaigns','release_warnings') THEN
   SELECT EXISTS(SELECT 1 FROM relief.releases WHERE id IN ((v->>'release_id')::uuid,(old_v->>'release_id')::uuid)
     AND status IN ('ready','published','retired')) INTO frozen;
 ELSE
   SELECT EXISTS(
     SELECT 1 FROM relief.release_campaigns rc JOIN relief.releases r ON r.id=rc.release_id
     JOIN relief.campaign_versions c ON c.id=rc.campaign_version_id WHERE r.status IN ('ready','published','retired') AND
     (c.id IN ((v->>'campaign_version_id')::uuid,(old_v->>'campaign_version_id')::uuid)
       OR (TG_TABLE_NAME='campaign_versions' AND c.id IN ((v->>'id')::uuid,(old_v->>'id')::uuid))
       OR (TG_TABLE_NAME='organizations' AND c.organization_id IN ((v->>'id')::uuid,(old_v->>'id')::uuid))
       OR (TG_TABLE_NAME='needs' AND EXISTS(SELECT 1 FROM relief.campaign_needs cn WHERE cn.campaign_version_id=c.id AND cn.need_id IN ((v->>'id')::uuid,(old_v->>'id')::uuid))))
     UNION ALL SELECT 1 FROM relief.release_warnings rw JOIN relief.releases r ON r.id=rw.release_id
     WHERE r.status IN ('ready','published','retired') AND
     (rw.warning_version_id IN ((v->>'warning_version_id')::uuid,(old_v->>'warning_version_id')::uuid)
       OR (TG_TABLE_NAME='warning_versions' AND rw.warning_version_id IN ((v->>'id')::uuid,(old_v->>'id')::uuid)))
   ) INTO frozen;
 END IF;
 IF frozen THEN RAISE EXCEPTION 'RETAINED_EVIDENCE_IMMUTABLE'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['campaign_versions','warning_versions','record_evidence','campaign_needs','release_campaigns','release_warnings','organizations','needs','sources','source_disasters'] LOOP
   EXECUTE format('CREATE TRIGGER freeze_registry BEFORE INSERT OR UPDATE OR DELETE ON relief.%I FOR EACH ROW EXECUTE FUNCTION relief.guard_registry()',t);
   EXECUTE format('ALTER TABLE relief.%I ENABLE ROW LEVEL SECURITY',t);
   EXECUTE format('REVOKE ALL ON relief.%I FROM PUBLIC',t);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION relief.publish_sources_v2(uuid,integer,uuid),relief.publish_corpus(uuid,integer,uuid),
 relief.registry_release_valid(uuid),relief.recovery_sources_command_v5(text,uuid,jsonb),
 relief.recovery_command(text,uuid,jsonb),relief.recovery_sources_valid_v5(uuid),relief.recovery_release_valid(uuid),relief.guard_registry() FROM PUBLIC;
DO $$ DECLARE role_name text; BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN
   REVOKE ALL ON FUNCTION relief.recovery_sources_command_v5(text,uuid,jsonb) FROM reliefcheck_app;
   GRANT SELECT ON relief.published_campaigns,relief.published_registry TO reliefcheck_app;
   GRANT EXECUTE ON FUNCTION relief.recovery_command(text,uuid,jsonb) TO reliefcheck_app;
 END IF;
 FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
   IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
     EXECUTE format('REVOKE ALL ON relief.warning_versions,relief.release_warnings,relief.published_registry,relief.published_campaigns FROM %I',role_name);
     EXECUTE format('REVOKE ALL ON FUNCTION relief.recovery_command(text,uuid,jsonb) FROM %I',role_name);
   END IF;
 END LOOP;
END $$;
COMMIT;
