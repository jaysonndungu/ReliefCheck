-- Keep anonymous idempotency storage bounded even when maintenance is overdue.
BEGIN;
CREATE FUNCTION relief.bound_request_keys() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,relief AS $$
BEGIN
 -- operations_command already holds this lock; retaining it here also protects operator inserts.
 PERFORM pg_advisory_xact_lock(2340,9);
 DELETE FROM relief.request_keys WHERE (scope,request_id) IN (
  SELECT scope,request_id FROM relief.request_keys WHERE expires_at<clock_timestamp() ORDER BY expires_at LIMIT 100
 );
 IF (SELECT count(*) FROM relief.request_keys)>=100000 THEN
  RAISE EXCEPTION 'ADMISSION_CAPACITY' USING ERRCODE='P0011';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER bound_request_keys BEFORE INSERT ON relief.request_keys FOR EACH ROW EXECUTE FUNCTION relief.bound_request_keys();
CREATE INDEX request_keys_expiry ON relief.request_keys(expires_at);
CREATE INDEX quota_buckets_expiry ON relief.quota_buckets(reset_at);
REVOKE ALL ON FUNCTION relief.bound_request_keys() FROM PUBLIC;
COMMIT;
