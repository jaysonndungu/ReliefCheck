# December 4 live acceptance work

This report distinguishes browser observations, actual hosted evaluation and isolated tests. It is AI-assisted work performed on the project owner's instruction, not a claim of human or TA approval.

## Live observations

The owner signed into the existing in-app browser. Recovery, Analytics and Usage logs loaded authenticated data. Recovery showed epoch 3 and release `15fa38e7-1454-49d4-a89e-fd6625a15560`. Analytics showed actual counts, latency samples and an explicit one-event telemetry gap; no fabricated accuracy metric was shown. Usage logs displayed safe timestamps, request IDs, status and duration. Admin menu navigation preserved the session.

A public Melissa landfall question returned a supported answer locating landfall near New Hope in southwestern Jamaica, citing the NOAA excerpt's Passage 2. Opening that excerpt displayed the separate publication/review dates and a notice that the original upload remained private. It also exposed a full-navigation logout bug. The fix was deployed in `85b8b22`: internal citation, source-back and home feature links now use the router. A real browser regression test with synthetic Auth and the real restricted SQL/API verifies that source and Compare navigation retain staff access. The live session was lost before the fix, so another owner sign-in is needed to continue authenticated publication; no credentials were extracted or persisted.

## New evidence prepared through the live Dataset UI

Three real pages were fetched by the hosted constrained ingestion worker, persisted as private originals, and inspected as cleaned passages. Dates were left unknown where the pages did not establish publication dates. Each review reason explicitly identifies AI-assisted administrator review on December 4.

| New approved source version | Source and inspected content |
| --- | --- |
| `0894274c-3616-4d04-b208-7f28554329ab` | Government of Jamaica / ODPEM Support Jamaica homepage, linked directly from GOV.UK; five passages, food/shelter/medical aid and relief-fund context |
| `eed86ea5-e657-4b54-b86d-32d0303b5977` | GOV.UK-linked IFRC Jamaica Melissa donation appeal, cross-checked with its IFRC emergency-page backlink; two passages |
| `45559d9c-88bb-44ad-b523-e845f231d0b2` | Full Cáritas DANA page in Spanish; four passages, Valencia aid and a broader multi-region Spanish response. Six-month statistics remain historical; no bank/Bizum destination is certified |

The following structured versions were approved separately with material field citations:

| Version | Scope |
| --- | --- |
| `a061ffaa-8021-4912-91d7-09e5eb92a65d` | Government of Jamaica / ODPEM Melissa fund; exact `https://supportjamaica.gov.jm/` homepage, review expires December 11 |
| `be2e3cf4-b7bd-4b59-8874-764bc15e4338` | IFRC Melissa appeal; exact GOV.UK-linked donation URL including its query, no platform-wide endorsement, review expires December 11 |
| `0263a79c-ab40-4868-a86f-f5b3526bb84f` | Cáritas DANA campaign information page; includes Valencia but is not Valencia-only, exact URL, review expires December 11 |
| `366629ab-9ef2-4332-b729-9b7acadf19c5` | Spain's attributed historical warning about `ayudavalencia.es`, publication date November 8, 2024. Original government report opened; no present-day fraud or blocking verdict, and the warned target was not visited |

Read-only database checks confirmed these versions are approved. **They are not published yet.** The active release and epoch remain unchanged, and the evaluation below measures the original four-source release. No fabricated conflict, retraction, expired approval or Jamaica warning was inserted to manufacture acceptance cases.

A fresh private schema dump was restored in disposable pgvector and its corpus fingerprint verified. Docker Desktop was initially stopped; after starting the existing installation, backup and restore succeeded. Backup files stay outside Git under the operator's private Codex directory. Original Storage objects were not deleted.

## UI issues fixed from the live checks

Dataset intake retained the previous source's webpage and file selection. Opening/resetting a source now clears these inputs; the queue button also checks that the approved URL canonically matches the saved provenance URL. The backend already rejected mismatches. Local validation passed: 72 UI tests, production build and bundle secret scan, and the real API/SQL Dataset browser workflow including the new session-navigation regression.

## Measured evaluation

`evals/results/2026-12-04-development-epoch3.json` contains 20 actual public API responses, with the release checked before and after each case. All eight answerable cases returned their labeled source/locator evidence, giving returned-evidence Recall@6 of 1.0. Exact expected statuses passed 18/20. `machinePass` is false and release acceptance remains false.

The two status mismatches are D09 (extractive fallback to real published evidence instead of insufficient evidence; no generated claims) and D12 (a partial answer rather than supported). D03's omission of the registration-check fact and D16's wording of requested versus completed blocking actions also need content-level adjudication. Do not silently change labels to fit results. Both GOV.UK chunks share one locator, so this metric cannot distinguish them; this limitation predates the run.

The hosted runner measures returned citations, not an independently exposed pre-generation retrieval trace, and cannot verify provider model IDs from public responses. It records those limits rather than claiming the independent hybrid acceptance gate has passed. Declared models and the similarity floor are frozen in the label file. Source-only labels are AI-reviewed and have limited, overlapping corpus coverage. Rate-limit cooldowns are honored using the same request UUID after pre-admission denial; uncertain/provider attempts are never retried.

Remaining work: frozen held-out run and claim-support adjudication; publish the reviewed records through a resumable build, then relabel affected current/registry cases against the new release; live exact-match/warning/lookalike/multi-target checks, need filtering and two-organization comparison; authenticated original download/anonymous denial, logs pagination and isolated recovery failure checks. Any destructive live clear or retention purge must remain distinct from read-only verification.
