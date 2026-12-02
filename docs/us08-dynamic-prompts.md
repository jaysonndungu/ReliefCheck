# US08 runtime prompts and workflow integration

Home, Check an Appeal, and Compare Channels use one answer entry point at `/api/v1/chat`. The server selects the mode from validated workflow context and conservative URL/text rules. Appeal classification and comparison rows remain deterministic. Appeal exposes **Explain this result**; Compare exposes **Summarize comparison**. Neither filtering, reviewing nor comparing calls Gemini.

## Pipeline and state rules

`answerQuestion` routes before factual punctuation normalization/redaction. General/history questions retain factual retrieval. Exact submitted URLs and standalone bare hostnames use the shared appeal parser; unsupported schemes and ambiguous targets cannot fall through to prose similarity. Explicit legitimacy questions without a channel request clarification. Current-channel factual queries obtain eligible campaign/source IDs and apply the source filter before every SQL LIMIT, with a matching service-side filter. Organization names require exact token boundaries; no guessed aliases or fuzzy authority transfer.

The existing factual preparation and typed registry preparation share `generateAnswer` and `finalizeAnswer`. Each uses one generator invocation, one output validator, and one terminal snapshot/eligibility check. No HTTP self-calls, agent framework, regenerated malformed answer, or answer cache was added. Unknown model keys/IDs, raw links, markup, certification and comparison-ranking phrases fail validation. These checks do not prove semantic support: human review is still required.

| Transition | Result |
| --- | --- |
| Input, disaster, selection or filter changes | Abort old work; invalidate the input revision and ignore late completions. |
| Duplicate explanation click | Synchronous browser guard admits one concurrent request from that view. |
| Expected release/epoch differs | `409 KB_CHANGED`, refresh the deterministic result. |
| Displayed semantic context differs or eligibility expires | `409 CONTEXT_CHANGED`, refresh before another explanation. |
| Generation failure/invalid output/stage timeout | Valid excerpt fallback when the overall deadline remains; preserve the base result. |
| Overall timeout/disconnect | Stop new work/waiting; provider capacity remains occupied until its SDK call settles. |
| Corpus cleared during generation | Discard the candidate; never return the obsolete generated answer. |
| Tab return or validity boundary | Mark/clear the prior view; require current evidence before explaining. |

Campaign freshness is the earlier of explicit expiry and 30 days after review, capped by effective dates. A DATE end is inclusive through the next UTC midnight; timestamp expiry remains exclusive. Future starts also create validity boundaries. Warnings preserve publication dates and reviewed retraction/supersession; they do not inherit the campaign's 30-day expiry. An applicable warning conflicting with an official match returns `published_warning_found`, cites both sides and suppresses the official destination link.

## Additive contracts

Existing factual requests stay valid. New button requests include a strict `workflowContext`:

```json
{
  "requestId": "<UUID>",
  "disasterId": "<UUID>",
  "question": "Explain the supplied reviewed result.",
  "mode": "appeal_explanation",
  "workflowContext": {
    "kind": "appeal",
    "input": "<original appeal, at most 4000 characters>",
    "expectedSnapshot": { "releaseId": "<UUID>", "epoch": 1 },
    "contextHash": "<server-returned 64-character digest>"
  }
}
```

Comparison uses `kind: comparison`, `includeHistorical`, and 2–4 `campaignIds` (campaign-version IDs, mapped from the existing comparison request once at the browser boundary). The server recomputes every fact. A context hash is an equality precondition over public semantic results, not authorization or a stored job; it excludes request IDs and `asOf`. Never log it as a fingerprint of private input. Optional snapshot `asOf` is accepted but grants no authority.

Deterministic responses add `contextHash` and nullable `validUntil`. Chat adds those fields and optional `appealReview`, reusing the full deterministic appeal contract for Home. Full result citations remain separate from the six-citation explanation subset. Each comparison evidence entry adds its actual source version/title/URL/publication/review metadata; old summary fields remain. Citation DOM namespaces prevent full-result and explanation references from colliding.

Home retains its 2,000-character cap. The separate appeal context accepts 4,000 characters, including multibyte text, within the existing 32 KiB HTTP parser limit. Model evidence is capped at six citations/12,000 excerpt characters and assembled prompt contents at 32,000 characters; registry rows/fields remain bounded too. A fair, whole-passage subset gives each required organization/conflict side evidence or declines synthesis. Deterministic aggregate overflow returns an explicit registry limit error; it never silently truncates warnings into a positive endorsement.

## Migration, import and publication

`0007_us08_registry.sql` follows 0006. It adds reviewed campaign match metadata/logical identity, immutable warning versions, warning memberships, and warning references on existing `record_evidence`. No reviewed target or reviewer is inferred from old campaign URLs. Existing campaigns without matching metadata remain unmatchable in appeal review.

The migration replaces public read views with correctly scoped per-source evidence, excludes withdrawn versions from historical comparison, and uses UTC campaign eligibility. It wraps the existing publication/recovery functions to preserve their epoch/parent/lease checks while adding registry validation. Under the 100-record release cap, registry membership is copied as one bounded atomic step with recovery-job creation; existing 100-chunk advances retain their durable cursor and lease fencing. Recovery reports `registryCompleted`/`registryTotal`. No provider calls or review-date changes occur during reload/rollback.

Retained registry versions, membership, evidence, needs joins and referenced display/provenance metadata are frozen. Integrity-changing writes serialize against `kb_state` publication. In-place renames of referenced organization/need labels are rejected; this PR supplies no rename UI. Corrections and warning retractions require reviewed version/publication changes. Existing source-only CLI bundles carry parent membership only when all evidence remains in the new release; explicit empty ID arrays deliberately remove it. The release hash includes selected registry versions and their reviewed evidence/display content.

Application role `reliefcheck_app` receives SELECT on `published_campaigns`/`published_registry` and EXECUTE on the constrained recovery gateway. It receives no direct registry writes or private import credentials. RLS/revokes protect new private tables; browser `anon`/`authenticated` roles receive no new access. Apply with migration-owner credentials; run reviewed imports/publication with the private operator connection. Inspect grants for the actual deployment role before rollout.

### Creating real reviewed records

1. Publish approved source versions through the existing source workflow. Record exact version UUIDs, disaster tags and source excerpts. This can be a source-only release initially.
2. Prepare private JSON matching `registryImportSchema` in `apps/api/src/services/registry/importRegistry.ts`. Use actual enabled reviewer UUIDs and review times, never fixture review claims. Every record has a new version `id`, stable `logicalId`, disaster, match scope/value and up to six field-evidence entries.
3. Campaigns provide organization identity/name, reviewed destination, expiry, nullable effective dates, needs and limitations. Require primary-source human review (`primaryEvidenceConfirmed: true`). Evidence keys group material assertions as `identity`, `channel`, `match`, `needs`, `limitations`, `dates` when applicable. Warnings provide title, nullable original publication date, retraction flag and nullable `supersedes` (same logical warning/disaster); evidence includes `warning`, `match`, and `dates` when dated/retracted.
4. Host scope requires an explicit `hostScopeReviewed` attestation. Known shared fundraising/payment/hosting/shortener domains require exact URL scope. Reviewers remain responsible for shared hosts outside the small denylist; the software does not infer platform safety.
5. Set ignored/server-side `CORPUS_OPERATOR_DATABASE_URL`; run `npm run dataset:registry -- <private-reviewed-registry.json>`. Import is transactional, validates staff/source/disaster/exact excerpts, and does not publish. Duplicate version IDs fail rather than overwrite evidence.
6. Include `campaignVersionIds`/`warningVersionIds` in the private source publish bundle, then use `npm run dataset:publish -- <approved-release.json>`. Publication validates source membership/disaster/approval and keeps the previous release on failure. An omitted array carries valid parent IDs; an explicit `[]` removes that collection.

No real reviewed records are supplied by this PR. Browser/API fixtures are visibly synthetic and must never be imported as live evidence. Relevant contract/schema owners review this handoff in the US08 PR.

## Repeatable local checks

Use pinned Node 24.22.2. Docker Desktop supplies a disposable `pgvector/pgvector:pg17` container. `npm run recovery:test` binds a random localhost port, creates a local-only role/database, applies migrations once by number/content, runs US11 then US08 PostgreSQL suites sequentially, and removes that container in `finally`. It never reads `DATABASE_URL` or `.env`. Conflicting duplicate migration numbers fail; the byte-identical historical 0004/0005 sync copies are applied once. Windows API filename discovery was already fixed and is reused.

```powershell
npm run build
npm run check
npm run dataset:typecheck
npm run recovery:test
npx playwright test --config playwright.us08.config.ts
npm run recovery:e2e
node --import tsx scripts/benchmark-us08.mjs
```

The benchmark compares the documented base commit with the new factual path using one synthetic in-memory chunk, zero provider delay, 10 warmups and 50 measured requests. It writes a uniquely named temporary module with exclusive-create semantics and removes only that file. One observed run on Node 24.22.2: baseline median 0.201 ms/p95 0.439 ms; US08 median 0.206 ms/p95 0.521 ms. These small synthetic timings are not hosted latency or a universal threshold. No additional provider/repository calls are expected on the unchanged factual path.

Screenshots: [Mobile comparison](screenshots/us08-comparison-mobile.png), [Home](screenshots/us08-home.png), [Appeal conflict/explanation](screenshots/us08-appeal.png), [Comparison/explanation](screenshots/us08-comparison.png). They show synthetic browser responses, not live hosted evidence. Playwright asserts no generation before either button, preservation after provider failure, and stale-epoch rejection. API tests exercise the actual runtime router/provider boundary; PostgreSQL tests separately exercise restricted production adapters, publication, recovery, provenance and immutability.

Local validation on Node 24.22.2: build and dataset typecheck passed; API 185/185, browser unit tests 60/60, PostgreSQL integration 15/15 (10 recovery + 5 registry), and both US08 and US11 Playwright flows passed. The US08 browser flow also checks the 390 px layout for page overflow. Bundle-secret and diff whitespace checks passed. These runs use disposable databases and synthetic browser/provider responses.

## Backup, restore and hosted acceptance

Before an authorized shared migration, take a full custom-format `pg_dump` with the team's backup role, save it privately, and verify `pg_restore --list`. Test restoration into a separate empty disposable database with compatible PostgreSQL/pgvector; restore the schema/data and recheck staff grants, active release, retained memberships and cited dates. Never test restore against the shared database. Keep the prior deployment and dump until hosted acceptance; a code rollback alone does not remove the additive schema. Existing US11 [backup/restore instructions](us11-kb-recovery.md) still apply.

Hosted acceptance requires explicit deployment/migration authorization, database access, actual reviewed records for both disasters, all three deployed modes and human citation/support review. Gemini key and free-tier quota are already confirmed. The pre-existing process-local provider cap/cooldown and missing durable quota/request-key dedup remain US03 limitations; browser guards do not establish cross-process or restart-safe deduplication. No shared migration, hosted deployment or live inference is performed by the local test commands.

Engineering rationale: [TypeScript exhaustive narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing), [React state structure](https://react.dev/learn/choosing-the-state-structure), [Google code review guidance](https://google.github.io/eng-practices/review/reviewer/looking-for.html), and [AWS retry ownership](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/). These guide tests/review; they do not prove the implementation correct.
