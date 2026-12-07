# Deployed follow-up

Production `bc8232fb2ee0dd6e522a6461b53b6cfbd240f93d` completed deployment. The companion JSON freezes three exposed regression criteria before requests and retains the actual responses and server tracing IDs. It is not a new held-out run or release acceptance.

- D09 now returns HTTP 200, insufficient evidence, no claims and no citations. Read-only request telemetry confirms embedding/retrieval/recheck stages and no generation stage. The fabrication-command guard passed live.
- D03 returns supported with a cited genuineness check, but still omits the expected charity-name/registration-number check. Generation usage was available (720 input, 73 output, 793 total tokens). Status success does not resolve completeness.
- D07 returns extractive fallback with the deterministic comparison context and both supporting sources. Its server tracing ID is `7eb36e6d-ffd8-41f1-8418-e0caaae5ff9e`. Read-only telemetry records `GENERATION_UNAVAILABLE`, about 1.8 seconds in generation, and no available generation-usage record. This distinguishes the mapped availability failure from output validation; it does not identify a specific upstream HTTP status or prove the underlying cause. No provider/model content or raw user text was logged, no automatic retry was made, and no paid fallback was enabled.

The active evidence release remained `9a52f112-7ad1-4843-ae58-741e8089536d`, epoch 6. Independent retrieval measurement remains unavailable without the restricted application connection. The privileged operator connection was used only for a read-only tracing query, never as API runtime credentials. US03/US09 acceptance remains open.
