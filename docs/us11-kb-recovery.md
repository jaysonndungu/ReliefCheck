# US11: Administrator knowledge-base recovery

Administrators can unpublish reviewed evidence, reconstruct a retained release in resumable batches, publish it explicitly, or roll back to a retained complete release. Reload uses the database's retained reviewed source versions, chunks, and matching embeddings. It does not fetch webpages, call Gemini, change review dates, or require private operator credentials in the web server.

## Integration and configuration

Recovery schemas are in `packages/contracts`; migration 0005 was applied during the December 2 rollout. Migrations 0009–0011 add operational maintenance, explicit release archiving and bounded request-key storage. Jayson coordinates migrations; Alex coordinates Auth and hosting. Current rollout and acceptance evidence are in the [operations handoff](remaining-stories-handoff.md).

After review, apply migration 0005 as the migration owner, not as the request-handler role. It creates durable recovery jobs, mutation receipts, and safe audit records; guards evidence belonging to retained complete releases against mutation; and adds a constrained `SECURITY DEFINER` command gateway with a fixed search path. The migration owner must be a trusted non-login owner or the existing trusted migration role. The application role must never own these functions or be permitted to replace them.

When `reliefcheck_app` exists, the migration grants it execute permission on **only** the recovery gateway. The API continues to use `DATABASE_URL` with the restricted request-handler credential. Keep the existing schema-usage and staff-role read grants/policy from the hosting runbook. For a differently named application role, the migration owner must grant `USAGE ON SCHEMA relief` and `EXECUTE ON FUNCTION relief.recovery_command(text,uuid,jsonb)` to that agreed role. Do not grant direct writes on recovery or corpus tables, or execution of the underlying publication function.

The HTTP layer verifies Supabase JWTs and reads the enabled staff role for every request. SQL also checks that the supplied server-authenticated actor is still an enabled admin, including when replaying a receipt. The actor never comes from the browser request body.

For the browser build, configure:

- `VITE_SUPABASE_URL`: the project's HTTPS URL.
- `VITE_SUPABASE_PUBLISHABLE_KEY`: its public `sb_publishable_` key, **never** a service-role, secret, or database key.

These two values are intentionally public and used only for Supabase Auth. Browser application data still travels through `/api/v1`. Vite reads the repository-root environment file in development; configure the same public variables on the web build service when deploying. Continue configuring `SUPABASE_AUTH_ISSUER` and `SUPABASE_AUTH_JWKS_URL` on the server. No new Gemini configuration is required.

Visit `/staff/login` with a provisioned staff account. Authentication uses Supabase's password flow and `/admin/me` verifies the application role. Sessions remain in memory, refresh while the page is open, and disappear on a full document reload. No public sign-up or role-assignment flow is added. The Admin navigation entry appears only after staff verification. Developers are denied recovery access. Existing US10/US12 screens are outside this PR and are not newly connected to real data here.

## API and recovery semantics

All endpoints below require a verified enabled administrator and return `Cache-Control: no-store`.

| Method/path under `/api/v1` | Input and result |
| --- | --- |
| `GET /admin/kb` | Current epoch, nullable active release, ten recent jobs, twenty recent audit records |
| `GET /admin/releases` | Optional UUID cursor; at most twenty summaries, eligibility, and next cursor; deterministic descending UUID order |
| `GET /admin/jobs/:id` | Safe durable job status and progress; no lease tokens |
| `POST /admin/kb/clear` | `requestId`, `expectedEpoch`, `confirmation: "CLEAR"` |
| `POST /admin/kb/reload` | `requestId`, `expectedEpoch`, `releaseId` |
| `POST /admin/jobs/:id/advance` | `requestId`; claim a lease and execute one bounded step |
| `POST /admin/jobs/:id/cancel` | `requestId`; invalidate the lease and mark the staging release failed |
| `POST /admin/releases/:id/publish` | `requestId`, `expectedEpoch`, `confirmation: "PUBLISH"` |
| `POST /admin/kb/rollback` | `requestId`, `expectedEpoch`, `releaseId`, `confirmation: "ROLLBACK"` |

Mutation replies contain `epoch`, nullable `activeReleaseId`, and the job when applicable. UUID request IDs are persisted with the authenticated actor, action, bounded payload, and result. Repeating a completed mutation returns the original receipt; reusing its key for another payload/actor/action returns 409. The browser retains an uncertain mutation's request ID for its Retry button. Reloading the browser loses that retry intent; refresh server status before taking a new action.

Clear locks the singleton corpus row, retires the active release, nulls its pointer, increments the epoch, and audits atomically. It never deletes evidence, staff, or logs. Public readiness and source/chat endpoints then report unavailable evidence. Existing generation snapshot checks discard results if clear/publication changes the epoch. Existing public pages revalidate when returning to the tab; already displayed content cannot be remotely erased.

Reload captures the current parent and epoch, creates a staging release from an eligible retained manifest, and copies its source membership. Each advance copies at most 100 ordered chunk-membership rows, reusing the original source versions, chunks, and embeddings. There are no network or model calls. The reviewed versions must cover both disasters, have nonempty source coverage, and retain complete matching embeddings. Existing limits of 100 sources and 2,000 release/disaster passage memberships are enforced.

The claim transaction commits a random fencing token and a 30-second lease. The separate advance transaction rechecks that token, expiry, job state, and epoch under locks before committing its batch and durable cursor. A crash before batch commit leaves progress unchanged; after lease expiry, Resume can reclaim it. A crash after commit is handled by the request receipt. Cancellation invalidates the lease. A temporary database failure preserves the last committed progress; retry after an outstanding lease expires. The browser advances every 300 ms while running; leaving the page stops advances. Reopen, sign in, and choose Resume. This works without a background worker or a long-lived hosting process.

Completing reload marks the build **Ready to publish**. Publication validates again and calls the existing `publish_corpus` transaction function. The old corpus remains active until this atomic switch. After a prior clear, the corpus stays unavailable until publication. A changed epoch returns `409 KB_CHANGED`; cancel the old build and start again. The existing CLI publisher shares the same corpus lock and remains supported.

Rollback only activates a complete previously published/retired release, revalidates it, advances the epoch, and records publication/audit history. It does not change evidence dates or declare old records current. US13/US14 remain responsible for their runtime eligibility rules when those integrations are available.

One unfinished recovery build is allowed; failed/cancelled builds release the slot. Administrators can now type `ARCHIVE` to archive up to five excess releases per action. The operation locks publication state, keeps two complete releases, protects active recovery references and observes a two-minute grace interval. It preserves source records, review dates, original files and publication history; archived headers remain visible and cannot be reloaded. Each action can also delete up to 500 unused embeddings whose profile/chunk is no longer required by a release or current draft. Logs uses bounded manual retention batches for 14-day request logs and 90-day safe audit records. The UI reports last maintenance and overdue status. No scheduled deletion or automatic Storage-object deletion is claimed.

## Tests and screenshots

Use Node **24.22.2** from `.node-version`, install dependencies with `npm ci`, and start Docker Desktop for database integration tests:

```text
npm run build
npm run api:test
npm run web:test
npm run dataset:typecheck
npm run check:bundle
npm run recovery:test
npx playwright install chromium
npm run recovery:e2e
```

`recovery:test` always creates and removes its own randomly named local pgvector container on a random loopback port. It never reads `DATABASE_URL` or `.env`, and the suite refuses non-loopback or incorrectly named databases. Its fixture reset is destructive only inside that disposable database. Tests cover clear/reload/publish/rollback, persisted progress, duplicate mutation/advance receipts, lease fencing, cancellation, missing embeddings, concurrent epoch mutations, CLI publication conflicts, actual application-role restrictions, and public snapshot/source invalidation. API tests also verify missing/expired tokens, disabled accounts, developers, input validation, and sanitized database failures.

Browser component tests cover confirmation, duplicate clicks, Resume, explicit publication, stale epochs, uncertain-request retry, database failure, credential errors, and in-memory Auth configuration. Playwright exercises the real website in Chromium with intercepted synthetic Auth/API records; it is **not** a hosted integration test. Screenshots are labeled synthetic:

![Desktop recovery with synthetic records](screenshots/us11-recovery-desktop.png)

![Mobile recovery with synthetic records](screenshots/us11-recovery-mobile.png)

Hosted acceptance remains pending until the reviewed migration/grants and public Auth configuration are installed by the team. Then sign in with a real admin account and demonstrate clear → reload → publish and rollback against the reviewed corpus. Do not claim owner/peer review or hosted acceptance based only on local tests.

## Backup and manual restore

Before a shared migration or major corpus change, the designated administrator (Jayson for US11 coordination) must arrange a private backup. Using a protected PostgreSQL service/password file, export a custom-format database dump with `pg_dump` and download any private source snapshots from Supabase Storage. Preserve the embedding profiles and embeddings so recovery does not require inference. Store these together on encrypted or access-controlled durable storage outside this repository and outside ephemeral hosting disks. Record the backup timestamp, corpus epoch/release, location, and responsible administrator without putting credentials into Git or logs.

Test the dump by restoring it with `pg_restore` into a **new local** PostgreSQL/pgvector database. Check source/release membership, embeddings, staff-role configuration, and known-answer/source flows; use isolated test authentication rather than production credentials. Confirm that the previous active release can be reactivated and that a deliberately incomplete build cannot publish. The automated integration suite tests transaction-level recovery; it does not replace a restore rehearsal using the team's actual backup.

This PR can reconstruct retained database evidence; it cannot recreate deleted original source objects or missing vectors. If retained artifacts are missing, recovery fails visibly and preserves the active pointer. Restore the private backup through the team's operator process or perform new ingestion and human review. Never silently refetch or invent replacement evidence.
