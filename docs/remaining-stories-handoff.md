# Remaining story implementation and acceptance

December 7 update: the reviewed expanded corpus is live as release `9a52f112-7ad1-4843-ae58-741e8089536d`, epoch 6, with seven sources, seventeen passages, three campaigns and one historical warning. Signed-in browser checks now cover actual webpage/TXT/PDF extraction, review/publication, private original download and anonymous denial, all three prompt modes, exact/lookalike/query/multiple-target appeal matching, disaster isolation, need filtering, two-organization comparison, metrics, log pagination, retained reload, saved recovery progress, publication and rollback. The TXT/PDF fixtures were rejected and never published. See the [live acceptance record](verification/2026-12-04-live-acceptance.md) for exact IDs and limits. Destructive clear/archive and failure injection remain isolated tests.

The original-release development and held-out evaluations completed, but did not pass acceptance: returned-evidence recall was 1.0 and 0.875 respectively. [AI claim review](../evals/results/2026-12-07-epoch3-claim-review.md) found one overstatement among fifteen generated claims and several completeness/status issues. Prompt precision and Analytics disaster names were corrected afterward; these fixes do not rewrite the historical scores. Independent retrieval measurement and a frozen evaluation of the expanded release remain open. The historical sections below describe the December 3 implementation and rollout.

The December 3 work closes operational implementation gaps while preserving the reviewed corpus. The active release remains `15fa38e7-1454-49d4-a89e-fd6625a15560`, epoch 3, using `gemini-embedding-001` at 768 dimensions. It contains four reviewed sources and six passages across the two disasters. It has no published campaign or warning records. No source review dates were changed and no synthetic records were published to the shared database.

## Implemented changes

US03 now reserves provider capacity in PostgreSQL before each SDK attempt, including ingestion. It enforces a shared two-call cap, shared cooldowns, conservative per-model request/token/day limits at 80 percent of configuration, signed-session limits, a five-request interactive cap and request UUID/payload deduplication. IP limits use a daily HMAC only with explicitly trusted proxy CIDRs. The deployment currently leaves proxy trust unset rather than accepting arbitrary forwarded addresses. Unknown provider timeout usage is not refunded. Completed request keys store no private response body. Provider calls are disabled without complete quota configuration.

The pinned Gemini SDK's implicit retries are disabled, so each reservation admits one attempt. Returned RetryInfo delays persist as shared cooldowns. Actual available generation token usage and embedding character usage enter request telemetry; absent usage stays absent. Source ingestion retains partial vectors and the returned cooldown before retrying. The operator publisher uses the same durable budget and capacity gate.

US10 Performance now uses the current verified admin session and real metrics API. It handles loading, errors/retry, time windows and role denial, and hides an old session's metrics immediately on sign-out. Operational status shows real capacity, provider reservations, cooldowns and active calls. It does not label reservations as billable usage.

US12 Logs normalizes PostgreSQL timestamps to the shared API contract and verifies cursor pagination against real SQL. It exposes bounded manual retention: up to 500 expired request rows and 500 rows from each safe audit log per batch. Retention is 14 days for requests and 90 days for safe audit records. Durable mutation receipts preserve uncertain retries. Last completed maintenance and an overdue message remain visible. No automatic scheduler is claimed. `/admin/logs` has a Vercel deep-link rewrite.

US11 Recovery adds explicit archival of excess releases with an expected epoch and typed `ARCHIVE` confirmation. Publication locking, active-job checks and a two-minute grace period preserve the current and previous complete releases. Archive removes old memberships and can remove up to 500 unused embeddings per action; original files, source records, dates and publication history remain. Archived headers cannot be reloaded. Original Storage objects and draft snapshots are not automatically deleted.

US09 has a versioned evaluation schema and executable harness. The original 40-case template is preserved. At the user's request, `evals/ai-reviewed-labels.json` now supplies 40 completed AI-reviewed cases with explicit provenance, including 16 supported factual labels and 24 abstention/registry/security cases. Source versions and locators were verified against the public evidence API. `--ai-reviewed` enables these diagnostics without claiming human gold review. Development and held-out runs bind to a fixed release/profile/model/floor, record passage recall and actual responses, and require a frozen development baseline for held-out runs. Human claim support review remains a separate release gate. See [evaluation instructions](../evals/README.md).

Public and staff writes enforce the configured Origin. Browser and HTML responses receive a CSP; Vercel service-scoped headers follow the [official configuration reference](https://vercel.com/docs/services/config-reference). Server secrets remain outside frontend configuration. Public errors and request events omit raw questions, appeal text, credentials and IPs.

## Shared contracts and migrations

The additive operations contract is in `packages/contracts/src/operations.ts`: admin status, retention and archive requests/results. The recovery release enum also accepts `archived`. Existing public evidence-status enums are unchanged. Kelechi owns US03/US08/US09, Alex US01/US10/US11, Anson US06/US12/US14, Conor US02/US04/US13 and Jayson US05/US07. Jayson coordinates these migration numbers and Alex deployment; this records implementation boundaries rather than claiming peer or TA review.

Migrations 0009 and 0010 were applied atomically after a fresh private schema dump was restored into disposable pgvector and tested with those exact files. Migrations 0011 and 0012 each received fresh backup/restore checks before application. Migration 0011 bounds request-key storage and indexes expiry cleanup. Migration 0012 installs the server-only telemetry grants and RLS policies previously left as manual runbook steps; an actual restricted-role metrics test exposed that omission. Before/after fingerprints confirmed unchanged release state, memberships, source contents/dates, chunk counts and embedding counts. The backups are outside Git in the operator's private Codex directory. No Storage originals were changed.

For later migrations, `scripts/rollout-operations.mjs` supports `backup`, `verify` and `apply`, with protected directory checks and exact-file hashes. Existing installations must use the explicit `--only=<migration.sql>` selection for an incremental migration; do not rerun 0009–0012 over the installed schema. Docker credentials travel in inherited environment variables, with verified TLS. The dump and diagnostic output stay private. A code rollback leaves the additive schema installed.

## Runtime configuration

Set the existing restricted `DATABASE_URL`, CA and Supabase Auth configuration. Private ingestion also needs `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and `DATASET_STORAGE_BUCKET`; the hosting console now shows those production settings present. Their presence does not establish authenticated hosted ingestion acceptance.

`PUBLIC_ORIGIN` must match the deployed frontend exactly. `SESSION_HMAC_SECRET` needs at least 32 characters of high-entropy secret material. Set all six `QUOTA_GENERATION_*` and `QUOTA_EMBEDDING_*` values from confirmed project limits. Production origin, signing configuration and quota values were saved through the existing hosting console, using the team's recorded quota verification. They took effect in the successful production deployment of `78151fc`. No new inference or billing-account verification is claimed. The project retains the existing free hosting setup.

Database and object-storage usage warn at 300 MB/500 MB and block new dataset builds at 350 MB/600 MB. Unknown object usage also blocks builds. Operational capacity reads use committed Supabase object metadata, not estimated vector sizes. The local browser fixture provides synthetic Storage metadata to exercise that gate.

## Verification and acceptance

Run the following on Node 24.22.2:

```text
npm run build
npm run check
npm run dataset:typecheck
npm run recovery:test
npm run check:dataset-package
npm run dataset:e2e
npm run recovery:e2e
npx playwright test --config playwright.us08.config.ts
npm run acceptance:smoke -- https://reliefcheck-mu.vercel.app new-hosted-results.json
```

Validation passed on Node 24.22.2: production build, 201 API tests, 68 browser component tests, 33 PostgreSQL integration tests, dataset typechecking and the US05/US08/US11 browser workflows. The isolated 85.4 MiB API/worker package passed TXT, PDF and HTML smoke checks. The final SDK retry-header wiring also passed its focused lifecycle tests. API suites run at two-file concurrency because starting every parser/jsdom tree simultaneously caused cold Windows workers to exceed their real extraction deadline. Extraction limits were not increased and tests were not skipped. PostgreSQL tests use randomly named disposable loopback containers; browser workflows use synthetic Auth/provider/Storage adapters with the real API, restricted SQL, publication and retrieval where specified.

Production commit `78151fc` was pushed to `main` and Vercel reported a successful deployment on December 3. All 24 public hosted smoke checks passed, including the real source evidence API, CSP, foreign-Origin rejection and anonymous admin denial. The release ID and epoch remained unchanged. No Gemini calls were made. Authenticated staff checks were explicitly not run because no verified staff token was available. The machine-readable result is [hosted-smoke-78151fc.json](verification/hosted-smoke-78151fc.json).

The hosted smoke command checks public pages, headers, health, disaster selection, snapshot, channel listing, deterministic unknown appeals, foreign-Origin rejection and anonymous admin denial. It never invokes Gemini or changes evidence. Optional `RELIEFCHECK_STAFF_TOKEN` enables authenticated read checks; an absent token is explicitly reported as unchecked. Destructive recovery tests belong in an isolated acceptance environment.

## Remaining evidence work

| Stories | Remaining acceptance |
| --- | --- |
| US01–US04 | Final hosted desktop/mobile checks, known answers for both events, opened source metadata and human citation support review |
| US05–US07 | Authenticated hosted TXT/PDF/web extraction, real source review, restart/resume and publication; private original download denial |
| US08 | All three deployed modes with actual reviewed campaign/warning data; deterministic base results preserved on provider failure |
| US09 | AI labels completed; additional positive registry coverage, measured frozen development/held-out runs and per-claim support report remain. Human review remains distinct from AI provenance |
| US10/US12 | Authenticated hosted admin metrics/log views and controlled request correlation; actual maintenance operation and pagination |
| US11 | Isolated hosted clear/reload/resume/publish/rollback and failed replacement preserving the active release |
| US13/US14 | Actual approved campaign/warning records for both events, at least two distinct organizations for one event, and the required match/conflict/expiry/filter/comparison cases |

Real review identities, dates and supporting passages remain required. The existing four sources lack coverage for the planned registry and evaluation set. Record each coverage gap and keep the dependent acceptance check open until evidence exists.
