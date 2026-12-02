# US05: staff data management

The website now saves source drafts and private snapshots, reviews immutable evidence versions, manages campaigns and published warnings, and builds releases through resumable jobs. Open **Menu → Dataset** after staff sign-in, or use `/admin/dataset`. `/admin/ingestion` opens the same workspace. The former pasted-token preview screen and its unused duplicate files were removed; the existing transient extraction API remains compatible.

## Workflow and authorization

1. Save source metadata and disaster tags. Upload TXT/Markdown or a text PDF, or propose an exact HTTPS webpage permission. Only administrators can approve/revoke webpage fetch permissions; permission approval does not approve evidence.
2. Resume extraction, open its source review, inspect original/extracted/cleaned text and warnings, and approve or reject the current revision. Browser previews render text, never source HTML. Original downloads require staff authentication and use an attachment with an octet-stream content type.
3. Save campaign or warning fields and choose approved, same-disaster passages for each material field. The server derives excerpts and locators. Campaign channel evidence requires a reviewed primary source. Existing organization and need IDs remain stable when their reviewed labels change; each version snapshots those labels.
4. Choose the next release’s complete source/campaign/warning membership. Start a build, then Resume. The active corpus stays unchanged. Builds require both disasters, 2–100 source versions, at most 100 registry versions, compatible normalized vectors, and at most 2,000 release/disaster passage memberships. Excluding a source needed by a selected record fails validation.
5. Review the build’s captured membership. **Ready to publish** does not activate anything. An administrator must type `PUBLISH`; atomic publication rechecks completeness, epoch, and parent. Use the existing recovery screen for clear, retained-release reload, and rollback.

Enabled developers and administrators can manage/review sources and records. The API derives actors from verified Supabase sessions and checks enabled roles on every request; the database gateway checks roles independently. Developers cannot publish or approve fetch permissions. Sessions remain in memory and are lost on page reload; jobs and drafts remain in PostgreSQL.

## Contracts, persistence, and failure handling

The additive bounded schemas live in `packages/contracts/src/dataset.ts`. All routes use `/api/v1/admin/dataset`: `capabilities`, `catalog`, cursor-paginated `items`, item `edit`/`review`/`history`/`artifact`/`original`, approved-source `evidence`, binary `uploads`, webpage `intakes`, `builds`, and job read/`advance`/`cancel`/`publish`. Upload metadata travels in bounded, validated headers; the binary body is capped at 2 MiB. Clients cannot supply an actor, authoritative evidence prose, a lease token, or an embedding vector.

Migration **0008_dataset_management.sql** adds drafts, revision snapshots, private artifact references, durable jobs, operation receipts, recovery audit metadata, and a common dataset/recovery/CLI staging slot. The application receives only execution of the constrained gateway; private tables have RLS and no PUBLIC permissions. Operator credentials are used only by migration/CLI tooling. Existing public read grants are preserved when views are replaced.

| Situation | Result |
| --- | --- |
| Repeated UUID and payload | Original durable mutation result; mismatched actor/payload conflicts |
| Same logical source, bytes, parser/preprocessor, metadata and tags | Reuse the snapshot; do not renew approval or retrieval dates |
| New webpage intake | Fetch again under current permission; identical content preserves the previous snapshot and review |
| Interrupted Storage upload | Persisted upload intent; retry the same file safely before advancing |
| Edited draft or stale review hash | `409 REVISION_CHANGED`; reopen and review the current revision |
| Lost API process or browser | Reopen/sign in, then Resume after an outstanding lease expires |
| Competing advances | One 60-second lease; token/expiry fencing prevents expired workers committing |
| Provider failure partway through a batch | Keep completed vectors; expose a safe retry state and cooldown |
| Cancellation or terminal failure | Invalidate the lease, release staging, preserve the active corpus |
| Concurrent publication/clear | `KB_CHANGED`; cancel the stale build and start against the new epoch |
| Missing schema/private Storage | Disable dependent actions with a visible capability message; existing public/US08/US11 paths remain available |

Build advances select at most five missing embeddings and share one 20-second provider-work deadline starting at request entry. Database commands retain their separate bounded statement/query timeouts and lease checks. No network/provider work holds a database transaction. Successful partial provider results are checkpointed even when another call fails. Matching embeddings are reused by exact input hash/profile, including within a batch; incomplete legacy embedding inputs fail visibly rather than guessing preprocessing.

File/HTML extraction runs in an isolated worker with a 20-second watchdog, a 128 MiB V8 old-generation limit, and a 4 MiB stack limit. Native allocations are additionally constrained by the input/page/text caps; this is not an OS-wide memory sandbox. PDF.js 6.5.438, Readability 0.6.0, jsdom 31.0.0, and ipaddr.js 2.5.0 are pinned. Limits are 2 MiB, 30 PDF pages, and 100,000 extracted characters. Scanned/no-text, encrypted/unreadable, and oversized documents fail visibly; OCR is outside this story. HTML scripts/subresources are disabled. Fetches use native HTTPS, all-answer public-address checks, pinned DNS addresses with original hostname certificate verification, no proxy/shared agent, at most three manually checked redirects, separate compressed/expanded byte caps, an HTML content-type check, and permission rechecks before connections and before accepting the snapshot.

Metadata-only corrections create real source versions using a metadata/review/provenance fingerprint, without fabricating an extractor version. Retained source URLs and campaign/need labels remain immutable snapshots. Migration adoption of legacy CLI text preserves its dates and explicitly marks absent originals. New CLI publication retains the original command interface, supports pre-0008 databases, shares staging when available, and reads existing immutable versions instead of issuing no-op updates against frozen rows. There is no automatic deletion or garbage collection.

## Local verification

Use the pinned Node **24.22.2**, `npm ci`, and Docker Desktop:

```text
npm run build
npm run api:test
npm run web:test
npm run dataset:typecheck
npm run check:bundle
npm run recovery:test
npm run check:dataset-package
npm run dataset:e2e
npm run recovery:e2e
npx playwright test --config playwright.us08.config.ts
```

The PostgreSQL runner creates a randomly named local pgvector/PostgreSQL 17 container on a random loopback port. It never reads `.env` or `DATABASE_URL`, refuses non-local test databases, and removes its container. It also upgrades a populated, frozen 0007 corpus and checks preserved dates, identities, source URLs, and public views. The US05 browser test uses the real HTTP API, parser, restricted database role, release publication, and public cited retrieval against its own disposable database; Auth, Storage and embeddings are synthetic local adapters. It restarts the API and reloads the browser before resuming. No hosted acceptance or new real-provider inference is claimed.

The Windows API test runner uses explicit filenames, so tests actually execute without shell glob expansion. Tests cover authentication/roles, stale review, pagination, UUID and semantic retries, Storage interruption, URL revocation, SSRF/pinning/redirect/decompression policy, text/PDF/HTML parsing, leases, partial-vector checkpoints, cancellation, failed replacement, immutable CLI retries, metadata corrections, registry dependencies, publication, and existing snapshot/rollback regressions. Browser component tests check unavailable schema, developer publication denial, and retrying the same operation ID.

The API build packages a traced isolated worker dependency tree in the ignored `.dataset-runtime` directory. Vercel includes that generated tree explicitly; the root-relative source entrypoint remains unchanged. `check:dataset-package` copies the traced package into an OS-temp directory, checks a 200 MiB project budget, and executes text/PDF/HTML workers there. This is a local packaging test, not proof of a hosted deployment. The tar override is scoped to the tracing tool’s pre-gyp dependency; it selects the patched tar 8.0.3. The lockfile audit must remain clean.

Synthetic local screenshots:

![Dataset workspace on desktop](screenshots/us05-dataset-desktop.png)

![Dataset workspace on mobile](screenshots/us05-dataset-mobile.png)

## Shared rollout and backup/restore follow-up

The authorized December 2 rollout completed the schema backup/restore check, shared migrations through 0008, private bucket creation, and public API recovery. No real-corpus publication or evidence-date change was performed. The following is the operator procedure; completion evidence and remaining hosted checks are recorded below:

1. Make a private custom-format `pg_dump` backup and export private Storage originals. Record the epoch, active release, schema version, backup location, and responsible administrator without putting secrets or dumps in Git. Test `pg_restore` into a new local pgvector database, restore Storage objects to a separate private bucket, and verify known citations and retained-release recovery.
2. Apply migrations through 0008 as the migration owner, verify the existing restricted `reliefcheck_app` role’s gateway/view grants, and confirm public/anon/Auth roles cannot read draft tables. Never use migration credentials in the API.
3. Create a private Supabase Storage bucket with no public/browser read/write policy. Set server-only `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `DATASET_STORAGE_BUCKET`. Keep the existing public browser Auth URL/publishable key and server JWT verification settings. The Gemini key and free-tier quota are already confirmed; no new provider setup is requested here.
4. Verify the built worker is present on Vercel and exercise a small TXT, text PDF, and approved webpage with a real staff account. Demonstrate a developer’s publication/permission denial and an administrator’s explicit publish, then public cited evidence and snapshot invalidation. Verify Storage outage, expired session, stale epoch, and Resume after a hosted process restart.
5. For a bad publication, use retained-release rollback. For a failed migration or missing database artifacts, restore the verified backup through the operator process into an isolated replacement first, validate membership/embeddings/identity dates, then perform a coordinated cutover. Restoring database rows does not recreate missing Storage originals. Cancel abandoned staging builds; remove unreferenced upload objects only through a separately checked manual procedure.

The worker packaging follows [Vercel’s file tracing guidance](https://vercel.com/kb/guide/how-can-i-use-files-in-serverless-functions) and [service-scoped function configuration](https://vercel.com/docs/services/config-reference). Authenticated hosted ingestion acceptance remains outstanding until the server Storage credential is configured.

## Completion evidence — December 2, 2026

Live rollout on December 2: a private custom-format backup of the existing `relief` schema was restored into disposable PostgreSQL/pgvector, and migrations 0003–0008 were tested against that restored corpus before being applied to the shared project. The active release, epoch, source contents and review dates, chunk count and embedding count were verified unchanged. The private `reliefcheck-source-snapshots` bucket now exists with a 2 MiB object limit and no browser object policies. Server credential configuration and hosted acceptance are separate from those completed database steps.

Vercel runtime logs exposed an ES-module startup error for flattened `app.js`. Root package configuration alone did not resolve it: automatic compiled-output detection selected the app factory before the server entrypoint, and the output directory lacked its own module declaration. The factory is now named `application`, and the build writes a `dist/package.json` declaring ES modules and `index.js` as the entrypoint. The package check guards both conditions. Deployment of `14b3829` was verified live: liveness, database/corpus readiness, disaster selection, and corpus snapshot returned 200; anonymous staff/dataset/recovery requests returned 401. A factual chat request returned a cited `partial` answer with hybrid retrieval against the preserved release at epoch 3. The browser showed Online, the disaster selector, and a configured staff email/password form.

Production `SUPABASE_URL` and `DATASET_STORAGE_BUCKET` are saved. Adding the existing service-role key awaits action-time confirmation; private uploads and authenticated hosted parser/resume/publication checks remain unverified. Channel listing returns 200 with an empty list because no campaign records are published in the retained corpus. Staff must review/publish real campaign and warning records before those features can show them; synthetic records were not inserted into production.

Integrated main through `338ebed`, preserving US06's PDF/web API adapters and approved-host configuration and US12's logs wiring. Both extraction paths use the pinned PDF.js 6.5.438 dependency; its worker entry is explicit so the retained extraction API also packages correctly. The US05 saved-work screen supersedes the transient pasted-token form.

Validation: production build; 193 API tests; 64 browser component tests; 25 actual PostgreSQL tests plus a populated 0007→0008 upgrade fixture; dataset typechecking; bundle-secret check; isolated text/PDF/HTML package smoke tests; and the US05, US08 and US11 Chromium workflows. The US05 workflow creates and approves sources, a campaign and a warning, restarts the API, resumes a build, publishes explicitly, verifies warning priority and retrieves cited evidence. Heap-heavy parser and jsdom suites were verified separately to avoid competing cold-start filesystem work on Windows. The entrypoint correction passed another production build, all 193 API tests, and isolated text/PDF/HTML package checks before deployment. Hosted checks above are separate from the synthetic local workflows.
