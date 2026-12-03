-- US03/US10/US12: private durable admission and bounded maintenance.
BEGIN;
CREATE TABLE relief.quota_buckets (
 key text PRIMARY KEY CHECK(length(key)<=180), used bigint NOT NULL CHECK(used>=0), reset_at timestamptz NOT NULL
);
CREATE TABLE relief.provider_leases (
 id uuid PRIMARY KEY, expires_at timestamptz NOT NULL, priority text NOT NULL CHECK(priority IN ('interactive','ingestion'))
);
CREATE TABLE relief.provider_cooldowns(model text PRIMARY KEY CHECK(length(model)<=100), until_at timestamptz NOT NULL);
CREATE TABLE relief.interactive_leases(token uuid PRIMARY KEY,expires_at timestamptz NOT NULL);
CREATE TABLE relief.request_keys (
 scope text NOT NULL CHECK(length(scope)=64), request_id uuid NOT NULL, input_hash text NOT NULL CHECK(length(input_hash)=64),
 token uuid NOT NULL, state text NOT NULL CHECK(state IN ('running','completed')), lease_until timestamptz NOT NULL,
 expires_at timestamptz NOT NULL, PRIMARY KEY(scope,request_id)
);
CREATE TABLE relief.maintenance_state(singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), completed_at timestamptz);
INSERT INTO relief.maintenance_state VALUES(true,NULL);
CREATE TABLE relief.maintenance_receipts(request_id uuid PRIMARY KEY,actor uuid NOT NULL,result jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['quota_buckets','provider_leases','provider_cooldowns','interactive_leases','request_keys','maintenance_state','maintenance_receipts'] LOOP
  EXECUTE format('ALTER TABLE relief.%I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('REVOKE ALL ON relief.%I FROM PUBLIC',t);
 END LOOP;
END $$;

CREATE FUNCTION relief.capacity_status() RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,relief AS $$
DECLARE db bigint:=pg_database_size(current_database()); storage_size bigint;
BEGIN
 IF to_regclass('storage.objects') IS NOT NULL THEN
  -- Supabase's committed object metadata measures real stored object bytes, across buckets.
  EXECUTE 'SELECT coalesce(sum(CASE WHEN metadata->>''size'' ~ ''^[0-9]+$'' THEN (metadata->>''size'')::bigint ELSE 0 END),0) FROM storage.objects' INTO storage_size;
 END IF;
 RETURN jsonb_build_object('databaseBytes',db,'storageBytes',storage_size,
  'capacityWarning',db>=300000000 OR coalesce(storage_size>=500000000,false),
  'capacityBlocked',db>=350000000 OR storage_size IS NULL OR storage_size>=600000000);
END $$;

-- All counters and claims serialize through one short transaction; no provider/network work here.
CREATE FUNCTION relief.operations_command(operation text, actor uuid, data jsonb DEFAULT '{}') RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,relief AS $$
DECLARE n timestamptz:=clock_timestamp(); item jsonb; current_used bigint; request_row relief.request_keys;
 result jsonb; last_run timestamptz; logs integer:=0; audits integer:=0; deleted integer; more_rows boolean; cached relief.maintenance_receipts;
BEGIN
 PERFORM pg_advisory_xact_lock(2340,9);
 DELETE FROM relief.interactive_leases WHERE expires_at<n;
 IF operation IN ('status','maintain') AND NOT EXISTS(SELECT 1 FROM relief.staff_roles WHERE user_id=actor AND enabled AND role='admin') THEN
  RAISE EXCEPTION 'FORBIDDEN' USING ERRCODE='P0011';
 END IF;
 IF operation='provider_reserve' THEN
  IF length(data->>'model') NOT BETWEEN 1 AND 100 OR data->>'priority' NOT IN ('interactive','ingestion') THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  IF EXISTS(SELECT 1 FROM relief.provider_cooldowns WHERE model=data->>'model' AND until_at>n) THEN
   RETURN jsonb_build_object('ok',false,'code','quota','retryAfter',ceil(extract(epoch FROM ((SELECT until_at FROM relief.provider_cooldowns WHERE model=data->>'model')-n))));
  END IF;
  DELETE FROM relief.provider_leases WHERE expires_at<n;
  IF data->>'priority'='ingestion' AND EXISTS(SELECT 1 FROM relief.interactive_leases) THEN RETURN '{"ok":false,"code":"busy","retryAfter":2}'::jsonb; END IF;
  IF (SELECT count(*) FROM relief.provider_leases)>=(CASE WHEN data->>'priority'='ingestion' THEN 1 ELSE 2 END) THEN
   RETURN '{"ok":false,"code":"busy","retryAfter":2}'::jsonb;
  END IF;
  IF jsonb_array_length(data->'buckets')<>3 THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
 ELSIF operation='request_claim' THEN
  SELECT * INTO request_row FROM relief.request_keys WHERE scope=data->>'scope' AND request_id=(data->>'requestId')::uuid;
  IF FOUND AND request_row.expires_at>n THEN
   IF request_row.input_hash<>data->>'inputHash' THEN RETURN '{"ok":false,"code":"REQUEST_CONFLICT"}'::jsonb; END IF;
   IF request_row.state='completed' THEN RETURN '{"ok":false,"code":"ALREADY_COMPLETED"}'::jsonb; END IF;
   IF request_row.lease_until>n THEN RETURN '{"ok":false,"code":"REQUEST_RUNNING","retryAfter":2}'::jsonb; END IF;
  END IF;
 END IF;
 IF operation IN ('provider_reserve','request_claim','rate') THEN
  DELETE FROM relief.quota_buckets WHERE key IN(SELECT key FROM relief.quota_buckets WHERE reset_at<n ORDER BY reset_at LIMIT 100);
  IF (SELECT count(*) FROM relief.quota_buckets)>=100000 THEN RETURN '{"ok":false,"code":"RATE_LIMITED","retryAfter":60}'::jsonb; END IF;
  IF operation IN ('request_claim','rate') AND (SELECT count(*) FROM relief.interactive_leases)>=5 THEN RETURN '{"ok":false,"code":"RATE_LIMITED","retryAfter":2}'::jsonb; END IF;
  IF jsonb_typeof(data->'buckets')<>'array' OR jsonb_array_length(data->'buckets') NOT BETWEEN 1 AND 8 THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(data->'buckets') LOOP
   IF length(item->>'key') NOT BETWEEN 1 AND 180 OR (item->>'units')::bigint<1 OR (item->>'limit')::bigint<1 OR
    (item->>'resetAt')::timestamptz<=n OR (item->>'resetAt')::timestamptz>n+interval '49 hours' OR length(item->>'prefix') NOT BETWEEN 1 AND 170 THEN RAISE EXCEPTION 'INVALID_INPUT'; END IF;
   SELECT coalesce(sum(used),0) INTO current_used FROM relief.quota_buckets
    WHERE left(key,length(item->>'prefix'))=item->>'prefix' AND reset_at>n;
   IF coalesce(current_used,0)+(item->>'units')::bigint>(item->>'limit')::bigint THEN
    RETURN jsonb_build_object('ok',false,'code',CASE WHEN operation='provider_reserve' THEN 'quota' ELSE 'RATE_LIMITED' END,
     'retryAfter',greatest(1,ceil(extract(epoch FROM ((item->>'resetAt')::timestamptz-n)))));
   END IF;
  END LOOP;
  IF operation IN ('request_claim','rate') THEN INSERT INTO relief.interactive_leases VALUES((data->>'token')::uuid,n+interval '120 seconds'); END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(data->'buckets') LOOP
   INSERT INTO relief.quota_buckets VALUES(item->>'key',(item->>'units')::bigint,(item->>'resetAt')::timestamptz)
   ON CONFLICT(key) DO UPDATE SET used=CASE WHEN relief.quota_buckets.reset_at>n THEN relief.quota_buckets.used ELSE 0 END+excluded.used,reset_at=excluded.reset_at;
  END LOOP;
  IF operation='provider_reserve' THEN
   INSERT INTO relief.provider_leases VALUES((data->>'token')::uuid,n+interval '120 seconds',data->>'priority');
  ELSIF operation='request_claim' THEN
   INSERT INTO relief.request_keys VALUES(data->>'scope',(data->>'requestId')::uuid,data->>'inputHash',(data->>'token')::uuid,'running',n+interval '120 seconds',n+interval '1 day')
   ON CONFLICT(scope,request_id) DO UPDATE SET input_hash=excluded.input_hash,token=excluded.token,state='running',lease_until=excluded.lease_until,expires_at=excluded.expires_at;
  END IF;
  RETURN '{"ok":true}'::jsonb;
 ELSIF operation='provider_release' THEN
  DELETE FROM relief.provider_leases WHERE id=(data->>'token')::uuid;
  RETURN '{"ok":true}'::jsonb;
 ELSIF operation='provider_cooldown' THEN
  INSERT INTO relief.provider_cooldowns VALUES(data->>'model',n+make_interval(secs=>greatest(1,least(86400,(data->>'seconds')::int))))
   ON CONFLICT(model) DO UPDATE SET until_at=greatest(relief.provider_cooldowns.until_at,excluded.until_at);
  RETURN '{"ok":true}'::jsonb;
 ELSIF operation='request_finish' THEN
  DELETE FROM relief.interactive_leases WHERE token=(data->>'token')::uuid;
  IF coalesce((data->>'complete')::boolean,true) THEN
   UPDATE relief.request_keys SET state='completed' WHERE scope=data->>'scope' AND request_id=(data->>'requestId')::uuid AND token=(data->>'token')::uuid;
  END IF;
  RETURN '{"ok":true}'::jsonb;
 ELSIF operation='maintain' THEN
  SELECT * INTO cached FROM relief.maintenance_receipts WHERE request_id=(data->>'requestId')::uuid;
  IF FOUND THEN
   IF cached.actor<>actor THEN RAISE EXCEPTION 'REQUEST_CONFLICT' USING ERRCODE='P0011'; END IF;
   RETURN cached.result;
  END IF;
  WITH doomed AS(SELECT request_id FROM relief.request_events WHERE occurred_at<n-interval '14 days' ORDER BY occurred_at,request_id LIMIT 500)
   DELETE FROM relief.request_events e USING doomed d WHERE e.request_id=d.request_id;
  GET DIAGNOSTICS logs=ROW_COUNT;
  WITH doomed AS(SELECT id FROM relief.dataset_audit WHERE occurred_at<n-interval '90 days' ORDER BY id LIMIT 500)
   DELETE FROM relief.dataset_audit e USING doomed d WHERE e.id=d.id;
  GET DIAGNOSTICS audits=ROW_COUNT;
  WITH doomed AS(SELECT id FROM relief.recovery_audit WHERE occurred_at<n-interval '90 days' ORDER BY id LIMIT 500)
   DELETE FROM relief.recovery_audit e USING doomed d WHERE e.id=d.id;
  GET DIAGNOSTICS deleted=ROW_COUNT; audits:=audits+deleted;
  DELETE FROM relief.quota_buckets WHERE key IN(SELECT key FROM relief.quota_buckets WHERE reset_at<n ORDER BY reset_at LIMIT 500);
  DELETE FROM relief.provider_leases WHERE expires_at<n;
  DELETE FROM relief.provider_cooldowns WHERE until_at<n;
  DELETE FROM relief.request_keys WHERE (scope,request_id) IN(SELECT scope,request_id FROM relief.request_keys WHERE expires_at<n LIMIT 500);
  DELETE FROM relief.maintenance_receipts WHERE request_id IN(SELECT request_id FROM relief.maintenance_receipts WHERE created_at<n-interval '90 days' LIMIT 500);
  more_rows:=EXISTS(SELECT 1 FROM relief.request_events WHERE occurred_at<n-interval '14 days') OR
   EXISTS(SELECT 1 FROM relief.dataset_audit WHERE occurred_at<n-interval '90 days') OR EXISTS(SELECT 1 FROM relief.recovery_audit WHERE occurred_at<n-interval '90 days');
  IF NOT more_rows THEN UPDATE relief.maintenance_state SET completed_at=n WHERE singleton; END IF;
  INSERT INTO relief.dataset_audit(actor_id,action,reason) VALUES(actor,'retention_maintenance','Bounded retention batch completed');
  result:=jsonb_build_object('deletedLogs',logs,'deletedAudit',audits,'more',more_rows,'status',relief.operations_command('status',actor,'{}'));
  INSERT INTO relief.maintenance_receipts VALUES((data->>'requestId')::uuid,actor,result,n);
  RETURN result;
 ELSIF operation='capacity' THEN RETURN relief.capacity_status();
 ELSIF operation='status' THEN
  SELECT completed_at INTO last_run FROM relief.maintenance_state WHERE singleton;
  RETURN relief.capacity_status() || jsonb_build_object('lastMaintenanceAt',last_run,'overdue',last_run IS NULL OR last_run<n-interval '1 day',
   'activeProviderCalls',(SELECT count(*) FROM relief.provider_leases WHERE expires_at>n),
   'quotas',coalesce((SELECT jsonb_agg(jsonb_build_object('key',key,'used',used,'resetAt',reset_at)) FROM
    (SELECT * FROM relief.quota_buckets WHERE key LIKE 'provider:%' AND reset_at>n ORDER BY key LIMIT 100) q),'[]'::jsonb),
   'cooldowns',coalesce((SELECT jsonb_agg(jsonb_build_object('model',model,'until',until_at)) FROM
    (SELECT * FROM relief.provider_cooldowns WHERE until_at>n ORDER BY model LIMIT 10) c),'[]'::jsonb));
 END IF;
 RAISE EXCEPTION 'INVALID_OPERATION';
END $$;
REVOKE ALL ON FUNCTION relief.capacity_status(), relief.operations_command(text,uuid,jsonb) FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN
  GRANT EXECUTE ON FUNCTION relief.operations_command(text,uuid,jsonb) TO reliefcheck_app;
 END IF;
END $$;
COMMIT;
