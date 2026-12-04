# ReliefCheck evaluation

December 4: [live acceptance report](../docs/verification/2026-12-04-live-acceptance.md) and `results/2026-12-04-development-epoch3.json` record actual hosted results. The public-API runner needs no database credentials:

```text
npm run eval:hosted -- https://reliefcheck-mu.vercel.app evals/ai-reviewed-labels.json evals/results/new-development.json --split=development
npm run eval:hosted -- https://reliefcheck-mu.vercel.app evals/ai-reviewed-labels.json evals/results/new-heldout.json --split=heldout --baseline=evals/results/new-development.json
```

Each invocation uses one anonymous test session, checks the pinned release around every case, records full answers and honors admission cooldowns. Output paths must be new. Held-out runs require a completed development baseline with the exact label-file hash and origin. This black-box measurement is returned-evidence recall; it does not expose independent pre-generation retrieval or verify the server's model IDs. Failures stay failures in the artifact, even when all expected passages were returned.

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
