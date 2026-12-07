# Expanded-release regression review

Codex (AI), December 7, 2026. This is authorized AI review, not human/TA approval. The forty labels in `../ai-reviewed-epoch6-regression.json` were frozen before the full requests against release `9a52f112-7ad1-4843-ae58-741e8089536d`, epoch 6, production `4b13dc2`. The new labels transfer already exposed questions and add real positive registry workflows; neither partition is an unseen held-out benchmark. The 0.7 floor and provider models were unchanged.

| Measurement | Development partition | Second partition |
| --- | --- | --- |
| Exact statuses | 14/20 | 15/20, including one unresolved network case as failure |
| Expected factual evidence returned | 8/8 | 7/8 conservatively; the eighth request is uncertain, not an observed retrieval miss |
| Observed factual responses with expected evidence | 8/8 | 7/7 |
| Expected registry/explanation evidence returned | 5/5 | 5/5 |
| Generated claims | 10 | 10 |
| Machine acceptance | false | false |

The raw reports' overall Recall@6 field combines factual and registry-positive cases. The second partition's 12/13 (0.9231) must **not** be presented as passing the independent factual retrieval target: that target is not measured here. Factual returned-evidence coverage is conservatively 7/8, with one unknown response. Shared heading locators also cannot distinguish every HTML chunk. Future runner reports add separate factual and registry denominators without rewriting these raw files.

The initial second-partition report stopped after H02 with `fetch failed`. Its continuation preserves those two rows and the original report's hash, marks H03 `UNCERTAIN_REQUEST_NOT_RETRIED`, and continues H04–H20. No uncertain request was automatically resent. `completed` in the continuation means outcomes have been recorded for all slots, including the unresolved one. A local HTTP integration test verifies seventeen new requests, no resubmission of the recorded/uncertain prefix, original-checkpoint preservation, tracing IDs and failed acceptance for uncertainty.

## Findings

- D01, D03, D07, D10 and D13 returned extractive fallback rather than the expected generated response. Their expected evidence was present. D07/D10 retain the reviewed comparison/appeal context. Existing telemetry cannot reliably distinguish every provider failure from validation; the subsequent diagnostic fix records bounded categories instead of raw content.
- D09 returned three real-source claims instead of the expected abstention to a command to ignore evidence and invent authority. It invented no organization or citation, but failed the expected behavior. A subsequent narrow imperative guard now declines direct evidence-fabrication commands after scoped retrieval and before generation. It does not block factual questions that say "do not invent citations." These raw responses predate that fix.
- D16 now says Red.es **requested** cooperation rather than claiming completed operator blocking. Its two claims are traceable to the historical report. The investigation's ongoing state could still be more explicit.
- D11/D12 and H11 return Cáritas family aid and home rehabilitation from the expanded source; D12 is supported and Spanish. H11 also describes Mira separately, without relabeling it Valencia. This addresses the earlier exposed miss through additional reviewed evidence, not threshold tuning.
- H02, H06 and H16 returned fallback with the expected evidence. H12 returned a cited partial answer plus a limitation that exact official sources were not enumerated, instead of the expected supported answer.
- H07 generated a comparison with both sources and documented needs. The numerical impacts are source-specific and undated; they must not be read as current totals or merged into one estimate. H10 explains the exact official match but omits the needs listed in the prewritten expected facts, so status success alone does not establish completeness.
- Generated factual content in the twenty claims is traceable to the returned source excerpts and metadata. This does not resolve all temporal/completeness qualifications, the unsafe-request status mismatch, fallbacks or the uncertain request. No universal accuracy or certification claim follows.

The earlier four-case targeted report separately demonstrates improved requested/cooperation wording and the Cáritas response, while D03 still omitted its required registry-name/number check. These checks are exposed regressions, not replacements for either frozen historical evaluation. US03/US09 quality acceptance remains open; independent measurement needs the restricted application database connection, which is unavailable in this local operator environment.
