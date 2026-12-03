-- US11: explicitly archive excess releases under the publication lock. Headers, dates,
-- sources, original files and publication history remain; retained releases stay complete.
BEGIN;
ALTER TABLE relief.releases DROP CONSTRAINT releases_status_check;
ALTER TABLE relief.releases ADD CHECK(status IN ('building','ready','published','retired','failed','archived'));
CREATE TABLE relief.release_retention_receipts (
 request_id uuid PRIMARY KEY,actor uuid NOT NULL,payload jsonb NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON relief.release_retention_receipts FROM PUBLIC;
ALTER TABLE relief.release_retention_receipts ENABLE ROW LEVEL SECURITY;
ALTER FUNCTION relief.operations_command(text,uuid,jsonb) RENAME TO operations_command_v9;
REVOKE ALL ON FUNCTION relief.operations_command_v9(text,uuid,jsonb) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN
 REVOKE ALL ON FUNCTION relief.operations_command_v9(text,uuid,jsonb) FROM reliefcheck_app;
END IF; END $$;
CREATE FUNCTION relief.operations_command(operation text,actor uuid,data jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,relief AS $$
DECLARE n timestamptz:=clock_timestamp(); state relief.kb_state; cached relief.release_retention_receipts;
 kept uuid[]; selected uuid; archived uuid[]:='{}'; removed integer; result jsonb;
BEGIN
 IF operation<>'archive' THEN RETURN relief.operations_command_v9(operation,actor,data); END IF;
 IF NOT EXISTS(SELECT 1 FROM relief.staff_roles WHERE user_id=actor AND enabled AND role='admin') THEN RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0011'; END IF;
 PERFORM pg_advisory_xact_lock(2340,9);
 SELECT * INTO STRICT state FROM relief.kb_state WHERE singleton FOR UPDATE;
 SELECT * INTO cached FROM relief.release_retention_receipts WHERE request_id=(data->>'requestId')::uuid;
 IF FOUND THEN
  IF cached.actor<>actor OR cached.payload<>data THEN RAISE EXCEPTION 'REQUEST_CONFLICT' USING ERRCODE='P0011'; END IF;
  RETURN cached.result;
 END IF;
 IF data->>'confirmation' IS DISTINCT FROM 'ARCHIVE' OR (data->>'expectedEpoch')::integer IS DISTINCT FROM state.epoch THEN RAISE EXCEPTION 'KB_CHANGED' USING ERRCODE='P0011'; END IF;
 SELECT array_agg(id) INTO kept FROM (
  SELECT r.id FROM relief.releases r LEFT JOIN relief.corpus_publications p ON p.release_id=r.id
  WHERE r.status IN ('published','retired') GROUP BY r.id
  ORDER BY (r.id=state.active_release_id) DESC NULLS LAST,max(p.published_at) DESC NULLS LAST,r.created_at DESC,r.id LIMIT 2
 ) keep;
 FOR selected IN
  SELECT r.id FROM relief.releases r WHERE r.status='retired' AND NOT(r.id=ANY(coalesce(kept,'{}')))
  AND r.created_at<n-interval '2 minutes'
  AND NOT EXISTS(SELECT 1 FROM relief.corpus_publications p WHERE p.release_id=r.id AND p.published_at>=n-interval '2 minutes')
  AND NOT EXISTS(SELECT 1 FROM relief.recovery_jobs j WHERE r.id IN(j.source_release_id,j.target_release_id) AND j.status IN('building','ready'))
  AND NOT EXISTS(SELECT 1 FROM relief.dataset_jobs j WHERE j.target_release_id=r.id AND j.status IN('queued','embedding','validating','ready','retryable_failed'))
  ORDER BY r.created_at,r.id LIMIT 5 FOR UPDATE OF r
 LOOP
  UPDATE relief.releases SET status='archived' WHERE id=selected;
  DELETE FROM relief.release_campaigns WHERE release_id=selected;
  DELETE FROM relief.release_warnings WHERE release_id=selected;
  DELETE FROM relief.release_chunks WHERE release_id=selected;
  DELETE FROM relief.release_sources WHERE release_id=selected;
  archived:=array_append(archived,selected);
  INSERT INTO relief.dataset_audit(actor_id,action,target_release_id,epoch_before,epoch_after,reason)
   VALUES(actor,'archive_release',selected,state.epoch,state.epoch,'Older than the two complete retained releases; grace interval passed');
 END LOOP;
 -- Embeddings are a reusable cache. Keep every profile required by any retained or staging
 -- release and every current source draft; do not delete source versions or Storage originals.
 WITH doomed AS(
  SELECT e.chunk_id,e.profile_id FROM relief.chunk_embeddings e JOIN relief.chunks c ON c.id=e.chunk_id
  WHERE e.created_at<n-interval '2 minutes'
  AND NOT EXISTS(SELECT 1 FROM relief.release_chunks rc JOIN relief.releases r ON r.id=rc.release_id WHERE rc.chunk_id=e.chunk_id AND r.embedding_profile_id=e.profile_id)
  AND NOT EXISTS(SELECT 1 FROM relief.dataset_items d WHERE d.approved_version_id=c.source_version_id)
  ORDER BY e.chunk_id,e.profile_id LIMIT 500
 ) DELETE FROM relief.chunk_embeddings e USING doomed d WHERE e.chunk_id=d.chunk_id AND e.profile_id=d.profile_id;
 GET DIAGNOSTICS removed=ROW_COUNT;
 result:=jsonb_build_object('archivedReleaseIds',archived,'deletedEmbeddings',removed,'status',relief.operations_command_v9('status',actor,'{}'));
 INSERT INTO relief.release_retention_receipts VALUES((data->>'requestId')::uuid,actor,data,result,n);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION relief.operations_command(text,uuid,jsonb) FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN
 GRANT EXECUTE ON FUNCTION relief.operations_command(text,uuid,jsonb) TO reliefcheck_app;
END IF; END $$;
COMMIT;
