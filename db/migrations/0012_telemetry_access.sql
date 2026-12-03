-- US10/US12: make the documented server telemetry grants part of repeatable setup.
-- Browser/anonymous roles receive no access; HTTP admin authorization remains mandatory.
BEGIN;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='reliefcheck_app') THEN
  GRANT USAGE ON SCHEMA relief TO reliefcheck_app;
  GRANT INSERT,SELECT ON relief.request_events TO reliefcheck_app;
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='relief' AND tablename='request_events' AND policyname='request_events_server_insert_v12') THEN
   CREATE POLICY request_events_server_insert_v12 ON relief.request_events FOR INSERT TO reliefcheck_app WITH CHECK(true);
  END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='relief' AND tablename='request_events' AND policyname='request_events_server_read_v12') THEN
   CREATE POLICY request_events_server_read_v12 ON relief.request_events FOR SELECT TO reliefcheck_app USING(true);
  END IF;
 END IF;
END $$;
COMMIT;
