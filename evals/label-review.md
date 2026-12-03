# AI-authored evaluation labels

Completed December 3, 2026 by Codex (AI), following the user's authorization to perform labeling. This is evaluation data only; it changes no published source approval, campaign status, official hostname, expiry, or source review date. The original incomplete template is preserved.

The 40 cases in `ai-reviewed-labels.json` bind to release `15fa38e7-1454-49d4-a89e-fd6625a15560`, epoch 3. Both splits contain ten cases per disaster and every requested category. There are eight factual positives and twelve negative cases per split. Questions and expected facts were authored from the published evidence, without inspecting generated answers or running Gemini. Negative cases distinguish missing evidence from proof of fraud or safety. Submitted security targets use reserved `.test` domains.

## Evidence actually inspected

All four source evidence endpoints were opened at the pinned release. Every expected source/version and locator was verified against those responses.

| Published source version | Supported labels | Limits |
| --- | --- | --- |
| `c8a8f0b9-9c76-4c45-9a30-16d0fd4052cb` | Melissa's landfall near New Hope in southwestern Jamaica and estimated winds of 185 mph / 295 km/h, in Passage 2 | Historical October 2025 event; no current weather claim |
| `0b037602-0791-46f8-a85a-8487e38a527b` | Dated UK guidance on donor checks, cash versus unsolicited goods, and the announced IFRC matching amount | No inference that the matching offer or a channel is current; both chunks share one locator, so source-plus-locator recall cannot distinguish them |
| `890b8324-d87e-49b9-a446-0afdeff20d3c` | Spain's historical response to suspected Bitcoin donation fraud, operator blocking requests, and official-source verification advice | Ongoing investigation in the text; no conviction or present blocking status. The hostname appears in the heading, so labels avoid requiring it from the body |
| `d30b0c74-eddc-4825-b8e4-42a6e21e5f15` | Direct family aid, home rehabilitation, and support for educational centers | No known publication date; no exact totals inferred from the heading; no current channel approval |

The Spanish cases include both Spanish-source questions and Spanish queries over English Melissa evidence. Each case lists required facts, prohibited claims, allowed source versions, expected passage locators, expected status, and whether abstention is acceptable. `supported` is the desired generated answer status for factual positives; an inference-disabled diagnostic may instead produce `extractive_fallback`, which remains recorded as a status mismatch rather than silently relabeling the expectation.

## Coverage gaps remain visible

There are no published campaign or warning registry records. Unknown and ambiguous appeal cases therefore expect `insufficient_evidence`; they must not be called fraudulent. Historical source warnings do not become structured current warnings. Comparison questions expect abstention until reviewed campaign data exists. No positive comparison explanation can be honestly labeled against this release. AI diagnostic validation permits that missing mode; human release validation still requires all three modes.

These splits reuse only four sources and six passages. Their paraphrases are useful regression checks, but are not independent corpus coverage or evidence of general accuracy. The older candidate questions in `docs/us09-retrieval-evaluation.md` require sources absent from this release and remain source acquisition leads. Do not count those candidates as completed positive cases.

AI provenance is stored on every case. The ordinary human-label parser rejects this file; `--ai-reviewed` explicitly opts into the diagnostic parser. Both paths retain `humanSupportReviewComplete: false` and `releaseAccepted: false` in results. No answer-support outcomes can be labeled until actual answer outputs exist. This change supplies labels, not measured recall, generated-answer entailment results, peer/TA review, or production registry approval.
