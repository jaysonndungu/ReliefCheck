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

These versions were subsequently published through the signed-in Dataset UI: build `ff763652-5c33-4fba-97eb-b8ba5c0d7bd8`, release `9a52f112-7ad1-4843-ae58-741e8089536d`, epoch 4. The captured membership was reviewed before typed publication: seven sources, seventeen passages, three campaigns and one historical warning. The evaluation below still measures the original four-source release. No fabricated conflict, retraction, expired approval or Jamaica warning was inserted to manufacture acceptance cases.

A fresh private schema dump was restored in disposable pgvector and its corpus fingerprint verified. Docker Desktop was initially stopped; after starting the existing installation, backup and restore succeeded. Backup files stay outside Git under the operator's private Codex directory. Original Storage objects were not deleted.

## UI issues fixed from the live checks

Dataset intake retained the previous source's webpage and file selection. Opening/resetting a source now clears these inputs; the queue button also checks that the approved URL canonically matches the saved provenance URL. The backend already rejected mismatches. Local validation passed: 72 UI tests, production build and bundle secret scan, and the real API/SQL Dataset browser workflow including the new session-navigation regression.

## Measured evaluation

`evals/results/2026-12-04-development-epoch3.json` contains 20 actual public API responses, with the release checked before and after each case. All eight answerable cases returned their labeled source/locator evidence, giving returned-evidence Recall@6 of 1.0. Exact expected statuses passed 18/20. `machinePass` is false and release acceptance remains false.

The two status mismatches are D09 (extractive fallback to real published evidence instead of insufficient evidence; no generated claims) and D12 (a partial answer rather than supported). D03's omission of the registration-check fact and D16's wording of requested versus completed blocking actions also need content-level adjudication. Do not silently change labels to fit results. Both GOV.UK chunks share one locator, so this metric cannot distinguish them; this limitation predates the run.

The hosted runner measures returned citations, not an independently exposed pre-generation retrieval trace, and cannot verify provider model IDs from public responses. It records those limits rather than claiming the independent hybrid acceptance gate has passed. Declared models and the similarity floor are frozen in the label file. Source-only labels are AI-reviewed and have limited, overlapping corpus coverage. Rate-limit cooldowns are honored using the same request UUID after pre-admission denial; uncertain/provider attempts are never retried.

The frozen held-out run completed: `evals/results/2026-12-04-heldout-epoch3.json` records 17/20 exact statuses and 7/8 returned gold passages (Recall@6 0.875). H11 missed the short Spanish Cáritas excerpt; H01 and H12 returned extractive fallback despite returning the labeled evidence. This is below the 90% target. Neither historical report is being rewritten after seeing its results. These exposed cases cannot become a new unseen held-out set.

AI claim review identifies D16's second claim as an overstatement: requesting operator cooperation does not establish completed blocking. D03 omits one required fact; H03 also omits verification before financial information. D12 states the correct three facts but returns partial. Provider-stage telemetry for fallback requests has no available generation-usage record; that alone does not distinguish provider denial from other provider failures. The old runner stored the body UUID rather than the separate server tracing UUID; future reports capture `X-Request-Id` for exact log correlation.

## December 7 live follow-up

The existing administrator session remained signed in through Dataset, source download, Performance and Recovery navigation. The footer showed Staff workspace and the menu included Analytics and Usage logs.

- **US13:** the Government of Jamaica homepage and the complete reviewed IFRC URL returned documented channels. A government lookalike hostname and a changed IFRC query returned insufficient evidence. Two valid links retained their separate matches while the aggregate requested disambiguation. The Spanish warned hostname returned an attributed historical warning in Valencia and insufficient evidence in Jamaica. The Cáritas result used the broader Spanish DANA campaign title. No submitted warning/lookalike target was fetched.
- **US14/US08:** the need filter selected the government campaign, resetting it restored both Jamaica organizations, and the two-organization comparison displayed different needs, exact channel scopes, dates and limitations. Optional comparison and appeal explanations both generated actual cited responses. No charity ranking or transaction guarantee was displayed.
- **US05:** Download original snapshot for the approved Support Jamaica source completed through the authenticated UI (`source-snapshot.bin`); SHA-256 matched the stored original (`caf5baa4ff7200de42bc03f60cac56e292493c83b099b571e09ab2e1ab7f0758`). An anonymous request for that actual item's original returned 401 UNAUTHENTICATED. Hosted TXT extraction job `cb87ddfb-9a11-4b34-aa75-450cee4b2a72` and text-PDF job `246d0e53-04fb-4f43-b3b5-d58c64a128e6` each completed one cleaned passage through the UI. Both clearly labeled synthetic drafts were rejected at revision 3 with explicit test-only reasons. They were never approved, embedded or published. The long single-line PDF fixture clipped at the page edge; its preview contains the visible text, not an assertion of full-document fidelity.
- **US10/US12:** real metrics loaded counts, latency samples, outcomes and a visible telemetry-gap warning. Logs showed safe metadata; two consecutive 50-record pages had no overlapping request IDs. Analytics incorrectly labeled valid disasters as unknown; a fix now loads the public disaster-name mapping and retains distinct IDs when names are unavailable.
- **US11:** a fresh private backup was restored into disposable pgvector with unchanged corpus fingerprints. Reloading the current release reused all seventeen passages and all four registry records, without inference. Navigating away and reopening retained the ready job. Publishing identical build `07159b41-12f2-4334-97fc-a9c874ff0d09` advanced epoch 4 to 5; rolling back to `9a52f112-7ad1-4843-ae58-741e8089536d` advanced it to 6. Public evidence membership stayed identical. Live clear and permanent archive were not performed; destructive failure cases remain isolated tests.

A read-only retention preflight found zero expired request, dataset-audit and recovery-audit rows. Maintenance was not invoked: its additional cleanup can permanently remove operational records. No retention purge is claimed.

Remaining acceptance: new-release evaluation including positive registry modes, independent pre-generation retrieval measurement and completion of claim-support adjudication. Local real API/SQL tests cover extraction and recovery failures, but are not described as hosted observations. Human/TA review remains distinct from the authorized AI review.

Hosted mobile follow-up used a 390 × 844 viewport. The question form and reviewed NOAA excerpt page fit the viewport, including the long advisory URL; opening evidence retained Staff workspace. The landfall request returned explicitly labeled extractive fallback containing the correct NOAA passage. This verifies the mobile degraded/source flow, not a generated-answer pass. The viewport was restored afterward. Production `4b13dc2` completed deployment and all 24 public smoke checks passed at epoch 6; the smoke script's authenticated flag remains false because the signed-in browser checks are separate evidence.

The expanded release's forty regression slots now have recorded outcomes: 14/20 and 15/20 expected statuses passed. One second-partition request remains uncertain after a network interruption and was not resent. Observed factual responses returned expected evidence (8/8 and 7/7), and each partition returned 5/5 expected registry evidence sets. This is returned evidence, not independent retrieval; the second partition's conservative factual denominator is 7/8 including uncertainty. The [detailed review](../../evals/results/2026-12-07-epoch6-review.md) preserves all failures and explains why the combined registry/factual metric cannot establish the retrieval target. Later code adds a narrow fabrication-command abstention guard, safe generation-failure categories and tested checkpoint continuation. Final local validation includes 208 passing API tests, 72 UI tests, production build, test typechecking and bundle scan. No all-story acceptance is claimed.

Production `bc8232f` subsequently completed deployment. A [three-case deployed follow-up](../../evals/results/2026-12-07-bc8232f-followup-review.md) verifies the fabrication-command abstention and traces a comparison fallback to `GENERATION_UNAVAILABLE`, distinct from output validation. The expected donor registration check is still omitted in the generated precautions answer. The current [story-by-story status](../story-status.md) therefore keeps US03/US09 quality acceptance open.

The subsequent procedural-prompt change in production `4f42a65` passed a build and 60 focused answer/mode tests and completed deployment. Its [single-case exposed follow-up](../../evals/results/2026-12-07-4f42a65-procedure-followup.json) now returns all relevant source checks: charity name/registration number, genuineness before financial information and asking the organization when in doubt. Each claim cites the actual GOV.UK passage. The historical evaluation results remain unchanged; this resolves the known omission, not the unavailable/uncertain responses or the missing independent retrieval benchmark.
