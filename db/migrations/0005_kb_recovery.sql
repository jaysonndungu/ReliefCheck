-- US11. Apply as migration owner; grant only recovery_command to the server role.
BEGIN;

CREATE TABLE relief.recovery_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_release_id uuid NOT NULL REFERENCES relief.releases,
  target_release_id uuid NOT NULL UNIQUE REFERENCES relief.releases,
  expected_epoch integer NOT NULL,
  status text NOT NULL CHECK (status IN ('building','ready','failed','cancelled','published')),
  completed integer NOT NULL DEFAULT 0 CHECK (completed >= 0),
  total integer NOT NULL CHECK (total BETWEEN 1 AND 2000),
  lease_token uuid, lease_until timestamptz,
  error_code text,
  created_by uuid NOT NULL REFERENCES relief.staff_roles(user_id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_recovery_staging ON relief.recovery_jobs ((true))
  WHERE status IN ('building','ready');
CREATE TABLE relief.recovery_operations (
  request_id uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES relief.staff_roles(user_id),
  action text NOT NULL, payload jsonb NOT NULL, result jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE relief.recovery_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES relief.staff_roles(user_id),
  action text NOT NULL CHECK (action IN ('clear','reload','publish','rollback','cancel')),
  release_id uuid REFERENCES relief.releases,
  previous_epoch integer NOT NULL, epoch integer NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON relief.recovery_jobs, relief.recovery_operations, relief.recovery_audit FROM PUBLIC;
ALTER TABLE relief.recovery_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE relief.recovery_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE relief.recovery_audit ENABLE ROW LEVEL SECURITY;

-- Frozen releases must remain reconstructable. Permit exact no-op CLI upserts.
CREATE FUNCTION relief.guard_retained_evidence() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, relief AS $$
DECLARE referenced boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME IN ('release_sources','release_chunks') THEN
    SELECT EXISTS(SELECT 1 FROM relief.releases WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.release_id ELSE OLD.release_id END
      AND status IN ('ready','published','retired')) INTO referenced;
  ELSIF TG_TABLE_NAME = 'source_versions' THEN
    SELECT EXISTS(SELECT 1 FROM relief.release_sources m JOIN relief.releases r ON r.id=m.release_id
      WHERE m.source_version_id=OLD.id AND r.status IN ('ready','published','retired')) INTO referenced;
  ELSIF TG_TABLE_NAME = 'chunks' THEN
    SELECT EXISTS(SELECT 1 FROM relief.release_chunks m JOIN relief.releases r ON r.id=m.release_id
      WHERE m.chunk_id=OLD.id AND r.status IN ('ready','published','retired')) INTO referenced;
  ELSIF TG_TABLE_NAME = 'chunk_embeddings' THEN
    SELECT EXISTS(SELECT 1 FROM relief.release_chunks m JOIN relief.releases r ON r.id=m.release_id
      WHERE m.chunk_id=OLD.chunk_id AND r.embedding_profile_id=OLD.profile_id
      AND r.status IN ('ready','published','retired')) INTO referenced;
  ELSIF TG_TABLE_NAME = 'releases' THEN
    referenced := OLD.status IN ('ready','published','retired') AND
      (NEW.parent_release_id, NEW.embedding_profile_id, NEW.manifest_hash, NEW.created_by, NEW.created_at)
      IS DISTINCT FROM (OLD.parent_release_id, OLD.embedding_profile_id, OLD.manifest_hash, OLD.created_by, OLD.created_at);
  END IF;
  IF referenced THEN RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='RETAINED_EVIDENCE_IMMUTABLE'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER freeze_release_sources BEFORE INSERT OR UPDATE OR DELETE ON relief.release_sources FOR EACH ROW EXECUTE FUNCTION relief.guard_retained_evidence();
CREATE TRIGGER freeze_release_chunks BEFORE INSERT OR UPDATE OR DELETE ON relief.release_chunks FOR EACH ROW EXECUTE FUNCTION relief.guard_retained_evidence();
CREATE TRIGGER freeze_source_versions BEFORE UPDATE OR DELETE ON relief.source_versions FOR EACH ROW EXECUTE FUNCTION relief.guard_retained_evidence();
CREATE TRIGGER freeze_chunks BEFORE UPDATE OR DELETE ON relief.chunks FOR EACH ROW EXECUTE FUNCTION relief.guard_retained_evidence();
CREATE TRIGGER freeze_embeddings BEFORE UPDATE OR DELETE ON relief.chunk_embeddings FOR EACH ROW EXECUTE FUNCTION relief.guard_retained_evidence();
CREATE TRIGGER freeze_release_manifest BEFORE UPDATE ON relief.releases FOR EACH ROW EXECUTE FUNCTION relief.guard_retained_evidence();

CREATE FUNCTION relief.recovery_release_valid(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, relief AS $$
 SELECT EXISTS(SELECT 1 FROM relief.releases r JOIN relief.embedding_profiles p ON p.id=r.embedding_profile_id
   WHERE r.id=target AND p.provider='gemini' AND p.dimensions=768)
 AND (SELECT count(*) FROM relief.release_sources WHERE release_id=target) BETWEEN 1 AND 100
 AND (SELECT count(*) FROM relief.release_chunks WHERE release_id=target) BETWEEN 1 AND 2000
 AND NOT EXISTS(SELECT 1 FROM relief.disasters d WHERE NOT EXISTS(
   SELECT 1 FROM relief.release_chunks c WHERE c.release_id=target AND c.disaster_id=d.id))
 AND NOT EXISTS(SELECT 1 FROM relief.release_sources m JOIN relief.source_versions v ON v.id=m.source_version_id
   WHERE m.release_id=target AND (v.review_state <> 'approved' OR NOT EXISTS(
     SELECT 1 FROM relief.release_chunks c WHERE c.release_id=target AND c.source_version_id=v.id)))
 AND NOT EXISTS(SELECT 1 FROM relief.release_chunks c JOIN relief.releases r ON r.id=c.release_id
   WHERE c.release_id=target AND NOT EXISTS(SELECT 1 FROM relief.chunk_embeddings e
     WHERE e.chunk_id=c.chunk_id AND e.profile_id=r.embedding_profile_id
       AND abs(extensions.vector_norm(e.embedding)-1)<0.001));
$$;

CREATE FUNCTION relief.recovery_job_json(j relief.recovery_jobs) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, relief AS $$
 SELECT jsonb_build_object('id',j.id,'sourceReleaseId',j.source_release_id,'targetReleaseId',j.target_release_id,
   'expectedEpoch',j.expected_epoch,'status',j.status,'completed',j.completed,'total',j.total,
   'errorCode',j.error_code,'createdAt',j.created_at);
$$;

-- One constrained gateway. The HTTP layer authenticates actor; SQL rechecks enabled admin.
-- No dynamic SQL, caller-chosen table names, URLs, credentials, or raw source text.
CREATE FUNCTION relief.recovery_command(operation text, actor uuid, data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, relief AS $$
DECLARE
  state relief.kb_state; job relief.recovery_jobs; src relief.releases;
  cached relief.recovery_operations; result jsonb; selected uuid; target uuid;
  request_key uuid; old_epoch integer; copied integer; lease uuid;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM relief.staff_roles WHERE user_id=actor AND enabled AND role='admin') THEN
    RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='FORBIDDEN';
  END IF;
  IF operation='state' THEN
    SELECT * INTO STRICT state FROM relief.kb_state WHERE singleton;
    RETURN jsonb_build_object('epoch',state.epoch,'activeReleaseId',state.active_release_id,
      'jobs',COALESCE((SELECT jsonb_agg(relief.recovery_job_json(j)) FROM
        (SELECT * FROM relief.recovery_jobs ORDER BY created_at DESC,id DESC LIMIT 10) j),'[]'::jsonb),
      'history',COALESCE((SELECT jsonb_agg(jsonb_build_object('action',a.action,'actorId',a.actor_id,
        'releaseId',a.release_id,'previousEpoch',a.previous_epoch,'epoch',a.epoch,'occurredAt',a.occurred_at))
        FROM (SELECT * FROM relief.recovery_audit ORDER BY id DESC LIMIT 20) a),'[]'::jsonb));
  ELSIF operation='releases' THEN
    RETURN (WITH page AS (
      SELECT r.*, (SELECT count(*)::integer FROM relief.release_sources WHERE release_id=r.id) AS sources,
        (SELECT count(*)::integer FROM relief.release_chunks WHERE release_id=r.id) AS chunks
      FROM relief.releases r WHERE (data->>'cursor' IS NULL OR r.id < (data->>'cursor')::uuid)
      ORDER BY r.id DESC LIMIT 21
    ), shown AS (SELECT * FROM page ORDER BY id DESC LIMIT 20)
    SELECT jsonb_build_object('releases',COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'id',id,'status',status,'createdAt',created_at,'manifestHash',manifest_hash,
      'sourceCount',sources,'chunkCount',chunks,
      'eligible',status IN ('ready','published','retired') AND relief.recovery_release_valid(id)) ORDER BY id DESC) FROM shown),'[]'::jsonb),
      'nextCursor',CASE WHEN (SELECT count(*) FROM page)>20 THEN (SELECT id FROM shown ORDER BY id LIMIT 1) ELSE NULL END));
  ELSIF operation='job' THEN
    SELECT * INTO job FROM relief.recovery_jobs WHERE id=(data->>'jobId')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='NOT_FOUND'; END IF;
    RETURN relief.recovery_job_json(job);
  END IF;

  -- Serialize epoch changes and operation deduplication with the existing publisher lock.
  SELECT * INTO STRICT state FROM relief.kb_state WHERE singleton FOR UPDATE;
  old_epoch := state.epoch;
  request_key := (data->>'requestId')::uuid;
  IF request_key IS NULL THEN RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='INVALID_RECOVERY_INPUT'; END IF;
  SELECT * INTO cached FROM relief.recovery_operations WHERE request_id=request_key;
  IF FOUND THEN
    IF cached.actor_id<>actor OR cached.action<>(CASE WHEN operation='claim' THEN 'advance' ELSE operation END)
      OR cached.payload<>(data - 'leaseToken') THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='REQUEST_CONFLICT';
    END IF;
    RETURN cached.result;
  END IF;

  IF operation IN ('clear','reload','publish','rollback') THEN
    IF state.epoch IS DISTINCT FROM (data->>'expectedEpoch')::integer THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='KB_CHANGED';
    END IF;
    IF operation IN ('clear','publish','rollback') AND data->>'confirmation' IS DISTINCT FROM upper(operation) THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='CONFIRMATION_REQUIRED';
    END IF;
  END IF;
  selected := (data->>'releaseId')::uuid;

  IF operation='clear' THEN
    selected:=state.active_release_id;
    UPDATE relief.releases SET status='retired' WHERE id=state.active_release_id;
    UPDATE relief.kb_state SET active_release_id=NULL,epoch=epoch+1,updated_at=now(),updated_by=actor
      WHERE singleton RETURNING * INTO state;
  ELSIF operation='reload' THEN
    IF EXISTS(SELECT 1 FROM relief.recovery_jobs WHERE status IN ('building','ready')) THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='RECOVERY_BUSY';
    END IF;
    SELECT * INTO src FROM relief.releases WHERE id=selected AND status IN ('ready','published','retired');
    IF NOT FOUND OR NOT relief.recovery_release_valid(selected) THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='RELEASE_INCOMPLETE';
    END IF;
    INSERT INTO relief.releases(parent_release_id,embedding_profile_id,manifest_hash,created_by)
      VALUES(state.active_release_id,src.embedding_profile_id,src.manifest_hash,actor) RETURNING id INTO target;
    INSERT INTO relief.release_sources SELECT target,source_version_id FROM relief.release_sources WHERE release_id=selected;
    INSERT INTO relief.recovery_jobs(source_release_id,target_release_id,expected_epoch,status,total,created_by)
      SELECT selected,target,state.epoch,'building',count(*)::integer,actor FROM relief.release_chunks WHERE release_id=selected
      RETURNING * INTO job;
  ELSIF operation IN ('claim','advance','cancel') THEN
    SELECT * INTO job FROM relief.recovery_jobs WHERE id=(data->>'jobId')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='NOT_FOUND'; END IF;
    IF operation='claim' THEN
      IF job.status<>'building' THEN RETURN jsonb_build_object('job',relief.recovery_job_json(job)); END IF;
      IF job.lease_until>clock_timestamp() THEN
        RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='JOB_BUSY';
      END IF;
      lease:=gen_random_uuid();
      UPDATE relief.recovery_jobs SET lease_token=lease,lease_until=clock_timestamp()+interval '30 seconds',updated_at=now()
        WHERE id=job.id;
      RETURN jsonb_build_object('leaseToken',lease);
    ELSIF operation='cancel' THEN
      IF job.status NOT IN ('building','ready') THEN
        RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='JOB_NOT_CANCELLABLE';
      END IF;
      UPDATE relief.recovery_jobs SET status='cancelled',lease_token=NULL,lease_until=NULL,updated_at=now()
        WHERE id=job.id RETURNING * INTO job;
      UPDATE relief.releases SET status='failed' WHERE id=job.target_release_id;
      selected:=job.target_release_id;
    ELSE
      IF job.status='building' THEN
        IF job.lease_token IS NULL OR job.lease_until IS NULL
          OR job.lease_token IS DISTINCT FROM (data->>'leaseToken')::uuid OR job.lease_until<=clock_timestamp() THEN
          RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='LEASE_EXPIRED';
        END IF;
        IF job.expected_epoch<>state.epoch THEN
          UPDATE relief.recovery_jobs SET status='failed',error_code='KB_CHANGED' WHERE id=job.id;
        ELSIF NOT relief.recovery_release_valid(job.source_release_id) THEN
          UPDATE relief.recovery_jobs SET status='failed',error_code='RELEASE_INCOMPLETE' WHERE id=job.id;
        ELSE
          INSERT INTO relief.release_chunks(release_id,chunk_id,source_version_id,disaster_id)
            SELECT job.target_release_id,chunk_id,source_version_id,disaster_id FROM relief.release_chunks
            WHERE release_id=job.source_release_id ORDER BY disaster_id,chunk_id LIMIT 100 OFFSET job.completed;
          GET DIAGNOSTICS copied=ROW_COUNT;
          UPDATE relief.recovery_jobs SET completed=completed+copied WHERE id=job.id RETURNING * INTO job;
          IF job.completed=job.total THEN
            IF relief.recovery_release_valid(job.target_release_id) THEN
              UPDATE relief.recovery_jobs SET status='ready' WHERE id=job.id;
              UPDATE relief.releases SET status='ready' WHERE id=job.target_release_id;
            ELSE
              UPDATE relief.recovery_jobs SET status='failed',error_code='RELEASE_INCOMPLETE' WHERE id=job.id;
            END IF;
          END IF;
        END IF;
        UPDATE relief.recovery_jobs SET lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=job.id RETURNING * INTO job;
        IF job.status='failed' THEN UPDATE relief.releases SET status='failed' WHERE id=job.target_release_id; END IF;
      END IF;
    END IF;
  ELSIF operation='publish' THEN
    SELECT * INTO job FROM relief.recovery_jobs WHERE target_release_id=selected AND status='ready' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='RELEASE_INCOMPLETE';
    END IF;
    IF job.expected_epoch<>state.epoch THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='KB_CHANGED';
    END IF;
    IF NOT relief.recovery_release_valid(selected) THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='RELEASE_INCOMPLETE';
    END IF;
    PERFORM relief.publish_corpus(selected,state.epoch,actor);
    UPDATE relief.recovery_jobs SET status='published',updated_at=now() WHERE id=job.id RETURNING * INTO job;
    SELECT * INTO STRICT state FROM relief.kb_state WHERE singleton;
  ELSIF operation='rollback' THEN
    IF NOT EXISTS(SELECT 1 FROM relief.releases WHERE id=selected AND status IN ('retired','published'))
      OR NOT relief.recovery_release_valid(selected) THEN
      RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='RELEASE_INCOMPLETE';
    END IF;
    UPDATE relief.releases SET status='retired' WHERE id=state.active_release_id;
    UPDATE relief.releases SET status='published' WHERE id=selected;
    UPDATE relief.kb_state SET active_release_id=selected,epoch=epoch+1,updated_at=now(),updated_by=actor
      WHERE singleton RETURNING * INTO state;
    INSERT INTO relief.corpus_publications(epoch,release_id,actor_id) VALUES(state.epoch,selected,actor);
  ELSE
    RAISE EXCEPTION USING ERRCODE='P0011', MESSAGE='INVALID_RECOVERY_INPUT';
  END IF;
  IF operation IN ('clear','reload','publish','rollback','cancel') THEN
    INSERT INTO relief.recovery_audit(actor_id,action,release_id,previous_epoch,epoch)
      VALUES(actor,operation,CASE WHEN operation='reload' THEN target ELSE selected END,old_epoch,state.epoch);
  END IF;
  result:=jsonb_build_object('epoch',state.epoch,'activeReleaseId',state.active_release_id);
  IF job.id IS NOT NULL THEN result:=result || jsonb_build_object('job',relief.recovery_job_json(job)); END IF;
  -- Lease tokens are internal and never stored in retry payloads or returned over HTTP.
  INSERT INTO relief.recovery_operations(request_id,actor_id,action,payload,result)
    VALUES(request_key,actor,operation,data - 'leaseToken',result);
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION relief.guard_retained_evidence(), relief.recovery_release_valid(uuid),
  relief.recovery_job_json(relief.recovery_jobs), relief.recovery_command(text,uuid,jsonb) FROM PUBLIC;
-- Explicitly revoke Supabase browser roles when present; no new Data API access.
DO $$ DECLARE role_name text; BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN
    GRANT EXECUTE ON FUNCTION relief.recovery_command(text,uuid,jsonb) TO reliefcheck_app;
  END IF;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=role_name) THEN
      EXECUTE format('REVOKE ALL ON relief.recovery_jobs, relief.recovery_operations, relief.recovery_audit FROM %I',role_name);
      EXECUTE format('REVOKE ALL ON FUNCTION relief.recovery_command(text,uuid,jsonb) FROM %I',role_name);
    END IF;
  END LOOP;
END $$;
COMMIT;
