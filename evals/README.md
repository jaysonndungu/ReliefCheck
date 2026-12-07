# ReliefCheck evaluation

**Unseen held-out (December 7):** [unseen/README.md](unseen/README.md) describes the human-written supplemental held-out set: `npm run eval:unseen -- catalog|build` resolves passage keys from the public API and freezes labels bound to the development labels hash; `eval:hosted` accepts the frozen file for `--split=heldout` only. `npm run test:live` runs three real Ask flows in a browser against the deployed site (manual; spends free-tier quota).

Independent retrieval can now use the hosted API without database credentials. Add `--retrieval-only` to `eval:hosted`: it selects answerable factual cases, sends `evidenceOnly: true`, requires the server's acknowledgment and no claims, and measures all selected passages before generation. Held-out mode requires a matching retrieval-only development baseline. Exact `excerptSha256` labels distinguish passages sharing one heading. Status checks do not apply in this mode; machine pass requires complete hybrid evidence matches, while human/release acceptance remains separate. `ai-reviewed-epoch6-exact-passages.json` freezes sixteen new factual questions and exact passage hashes before inference; eight queries per partition reuse the reviewed corpus, while the other workflow cases retain their explicit regression provenance.

December 7: the original development and held-out reports are preserved under `results/2026-12-04-*-epoch3.json`, with [AI claim review](results/2026-12-07-epoch3-claim-review.md). The expanded corpus is release `9a52f112-7ad1-4843-ae58-741e8089536d`, epoch 6. `ai-reviewed-epoch6-regression.json` freezes forty transferred regression cases, adding actual positive campaign, historical warning, comparison and optional explanation workflows before running them. Its development/heldout fields retain the harness's twenty-case partition format; the old questions and their outputs have already been exposed. **Neither partition is a new unseen held-out benchmark.** The selected-disaster published sources are allowed, while expected supporting source/locator labels remain explicit. Shared HTML heading locators limit passage discrimination. No threshold tuning or human approval is implied. Original epoch 3 labels and scores remain unchanged.

The four-case `results/2026-12-07-epoch6-targeted-regression.json` records the earlier deployed follow-up with criteria frozen before calls and explicit exposed-case provenance. The blocking answer preserves requested cooperation and the Cáritas miss now returns supporting expanded-source evidence. The precautions answer still omits a required registry check; a supported status alone does not pass completeness.

Later deployment `4f42a65` adds a general instruction to preserve every relevant procedural check. `results/2026-12-07-4f42a65-procedure-followup.json` verifies the previously omitted registration/name check alongside genuineness and asking for more information. This exposed single-case success does not rewrite either frozen evaluation or establish general completeness.

December 4: [live acceptance report](../docs/verification/2026-12-04-live-acceptance.md) and `results/2026-12-04-development-epoch3.json` record actual hosted results. The public-API runner needs no database credentials:

```text
npm run eval:hosted -- https://reliefcheck-mu.vercel.app evals/ai-reviewed-labels.json evals/results/new-development.json --split=development
npm run eval:hosted -- https://reliefcheck-mu.vercel.app evals/ai-reviewed-labels.json evals/results/new-heldout.json --split=heldout --baseline=evals/results/new-development.json
```

Each invocation uses one anonymous test session, checks the pinned release around every case, records full answers and honors admission cooldowns. Output paths must be new. Held-out runs require a completed development baseline with the exact label-file hash and origin. This black-box measurement is returned-evidence recall; it does not expose independent pre-generation retrieval or verify the server's model IDs. Failures stay failures in the artifact, even when all expected passages were returned.

For an interrupted matching run, `--resume-from=<incomplete-report.json>` writes a new report, preserves the recorded prefix and binds it to the prior report's SHA-256. It does **not** resend the uncertain request: that row is marked `UNCERTAIN_REQUEST_NOT_RETRIED`, fails status acceptance and counts absent returned evidence conservatively as zero. Remaining cases continue normally. `completed` then means every case has a recorded outcome, including uncertainty; `uncertainCaseCount` and `machinePass` expose the unresolved case. Original checkpoint files remain unchanged. Network/provider uncertainty is never silently converted into success.

`ai-reviewed-labels.json` contains 40 completed cases labeled by Codex at the user's request: 20 development and 20 held-out, 16 answerable factual cases and 24 abstention/registry/security cases. Expected passages were checked against the deployed public evidence API at release epoch 3. The reviewer is explicitly `Codex (AI)` and `humanReviewed` remains false. See [label rationale and coverage](label-review.md). These labels can be used with `--ai-reviewed`; they do not count as human-reviewed gold or release acceptance.

```text
npm run eval -- run evals/ai-reviewed-labels.json evals/ai-development-diagnostics.json --split=development --ai-reviewed
npm run eval -- run evals/ai-reviewed-labels.json evals/ai-heldout-diagnostics.json --split=heldout --baseline=evals/ai-development-diagnostics.json --ai-reviewed
```

These commands need the restricted application database connection. They make no inference calls without `--live`. Results record `labelReview: ai`, leave release acceptance false, and return an incomplete-evaluation exit status for lexical diagnostics. Live evaluation still needs current quota confirmation. No live run or measured recall is implied by label completion.

`pending-review.json` is a 40-case template captured from the active reviewed release. Its unanswered fields and `humanReviewed: false` deliberately fail validation. Complete real questions, source/version IDs and locators, expected statuses, required facts, prohibited claims and actual human reviewer fields before running it. The old question leads in `docs/us09-retrieval-evaluation.md` are also unreviewed.

Each half needs 20 cases spanning both disasters, all three chat prompt modes, factual questions, warnings, unknown and ambiguous targets, historical/current distinctions, comparison, unrelated questions and injection attempts. Include Spanish retrieval against the Valencia sources. Keep synthetic security tests separate from real-source quality labels. Positive comparison and appeal cases require real reviewed registry records; the current source-only release cannot supply those labels.

## Prepare labels

Use Node 24.22.2. Normal operation uses the restricted `DATABASE_URL`. Template preparation can use an explicitly selected operator connection inside a read-only transaction:

```text
npm run eval -- prepare evals/new-pending-review.json --operator-readonly
```

Preparation makes no provider calls or database mutations. The output binds labels to a release, epoch, embedding profile, model IDs and retrieval floor. It never fills a reviewer or generates an answer key. Existing files are preserved through exclusive-create writes.

## Measure a frozen release

The restricted application connection, migration 0009 or later, explicit models and all six quota settings are required for live runs. Confirm actual project free-tier capacity first. The `--quota-confirmed` flag records the operator's check; it is not a substitute for checking the account.

```text
npm run eval -- run evals/reviewed-labels.json evals/development-results.json --split=development --live --quota-confirmed
npm run eval -- run evals/reviewed-labels.json evals/heldout-results.json --split=heldout --baseline=evals/development-results.json --live --quota-confirmed
```

Tune the similarity floor only on development cases. Freeze it and the models/release before a held-out run. The harness rejects a changed release/profile/model or a held-out configuration that differs from its development baseline. Each chat case measures selected evidence before synthesis, then separately records the full answer. This can use two query embeddings and one generation call per case, so budget the run accordingly. Deterministic appeal/comparison cases make no provider calls.

Without `--live`, the harness records lexical/excerpt diagnostics and returns an incomplete evaluation status. A quota-limited lexical run cannot count as a completed hybrid run. Results include per-case passage numerator/denominator, Recall@6, status checks, unexpected sources, citation checks, observed serial latency and actual answers. Serial evaluation timings do not establish the two-user load target.

## Human support review and release gate

Review every returned material claim against its actual citations and record the reviewer and outcome in a separate support-review report bound to the result file and release. Record coverage gaps, retrieval misses and generation errors separately. The harness leaves `humanSupportReviewComplete` and `releaseAccepted` false; structural checks cannot prove entailment.

Release evidence must show the full deterministic appeal matrix passing, no cross-event/draft leakage or invented citations, correct historical/current behavior, initial answerable held-out Recall@6 of at least 90 percent, and support for every material released claim. Fix support failures or route the affected case/class to abstention and rerun the affected checks. Report counts and unresolved cases without claiming universal fraud-detection accuracy.
