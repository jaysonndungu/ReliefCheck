# US04 evidence contract handoff

`packages/contracts` adds only `SOURCES_PATH` and `sourceEvidenceResponseSchema`. The response reuses the US02 snapshot and citation field schemas, with a bounded list of reviewed `{locator, excerpt}` entries. Existing `/chat` callers do not change. The new caller is the browser `/sources/:sourceVersionId` page; the API route is `GET /api/v1/sources/:sourceVersionId`.

The optional `releaseId` and `epoch` query parameters must appear together. Answer links include both so an evidence page cannot silently show excerpts from a different release. A direct page visit without them requests the current published version. Responses are `no-store`; stale snapshots return `KB_CHANGED`, unavailable sources return `SOURCE_UNAVAILABLE`, and missing corpus or infrastructure returns a 503 error envelope.

`SourceEvidenceRepository` is implemented by `createPublishedCorpus` and wired in `apps/api/src/index.ts` when PostgreSQL is configured. Its lookup checks active release membership and source approval and returns permitted excerpts; the final snapshot check detects withdrawal. Private object keys, uploads, drafts and versions outside the active release are excluded. The prior null-adapter integration dependency is resolved. Hosted citation/support acceptance is tracked in the [operations handoff](remaining-stories-handoff.md).
