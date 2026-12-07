# US09 unseen held-out questions

The earlier held-out partitions (H01–H20) have been run and reviewed, so they are no longer unseen. This folder holds a new held-out set written by a human who has not tuned against it. Claude and Codex do not write these questions, facts or answers; the tools only resolve passage keys and freeze the file.

Release: `9a52f112-7ad1-4843-ae58-741e8089536d`, epoch 6. Similarity floor: 0.7, with dotted identifiers such as `Red.es` kept as lexical terms (commit 29b763c). Development baseline: [`../results/2026-12-07-dev-retrieval-only-floor07-dotted.json`](../results/2026-12-07-dev-retrieval-only-floor07-dotted.json), retrieval-only, Recall@6 8/8 = 1.0. The earlier 0.65 run ([7/8](../results/2026-12-07-dev-retrieval-only-floor065.json)) missed D16, an English question about a Spanish passage; the dotted-identifier fix was made on development evidence only.

## 1. Read the passages

[`passage-catalog-epoch6.md`](passage-catalog-epoch6.md) lists all 17 published passages (7 sources) with a key such as `HUR-3.1` or `VAL-1.2`. It was generated from the public API:

```text
npm run eval:unseen -- catalog https://reliefcheck-mu.vercel.app evals/ai-reviewed-epoch6-tuned.json <new-file.md>
```

## 2. Write the questions

Edit [`questions.json`](questions.json). Write at least **10 answerable questions**, covering **both disasters**, in your own words. Each entry:

```json
{
  "id": "H21",
  "disaster": "hurricane-melissa",
  "category": "factual",
  "question": "<your question>",
  "passages": ["HUR-3.1"],
  "requiredFacts": ["<what a correct answer must say>"],
  "prohibitedClaims": ["<what a correct answer must not say>"]
}
```

- `id`: H21 to H99, distinct.
- `disaster`: `hurricane-melissa` or `valencia-dana`.
- `category`: `factual`, `spanish`, `warning`, `historical`, `current`, `unknown` or `unrelated`.
- `passages`: every passage needed to answer. An empty list marks an unanswerable question, which is expected to abstain. Abstention questions are welcome but do not count toward the 10.
- Ask what a real donor would ask. Do not copy the passage wording, and do not reuse an earlier question. The builder rejects any question that shares 60% or more of its content words with an earlier label.
- Include some English questions about the Spanish Valencia passages. Development showed this was the weakest case (fixed on development only), so the held-out set should measure whether the fix generalizes.

## 3. Freeze

```text
npm run eval:unseen -- build https://reliefcheck-mu.vercel.app evals/ai-reviewed-epoch6-tuned.json evals/unseen/questions.json evals/unseen/heldout-unseen-epoch6.json
```

The builder checks that the live release is still epoch 6, then resolves each key to the exact live passage (source version, locator, SHA-256). It records you as the human reviewer, freezes the floor configured in this checkout, and binds the file to the development labels' hash. It never overwrites an existing file. **Commit the frozen file before any run**, and do not edit it afterwards.

## 4. Run once on the live site

```text
npm run eval:hosted -- https://reliefcheck-mu.vercel.app evals/unseen/heldout-unseen-epoch6.json evals/results/<date>-unseen-retrieval-only.json --split=heldout --retrieval-only --baseline=evals/results/2026-12-07-dev-retrieval-only-floor07-dotted.json
npm run eval:hosted -- https://reliefcheck-mu.vercel.app evals/unseen/heldout-unseen-epoch6.json evals/results/<date>-unseen-generated.json --split=heldout --baseline=evals/results/2026-12-07-dev-retrieval-only-floor07-dotted.json
```

The first command measures Recall@6 before any generation; the 90% target is judged on it. The second records generated answers, which then need a human claim-support review. Failures stay failures.
