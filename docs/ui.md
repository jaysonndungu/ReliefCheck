# ReliefCheck UI handoff

Read [ai.md](../ai.md) and the assigned story before changing a public workflow. The browser uses the clients in `apps/web/src/features`, the shared schemas in `packages/contracts/src/index.ts`, and same-origin `/api/v1` requests. Vite proxies those requests to Express during development. Validate new wire fields with the relevant story owners before using them.

## Design and layout

| Token | Use |
| --- | --- |
| `#FFFCF8` | Warm-white page canvas |
| `#F9E8E5` | Blush hero, icon, and current navigation backgrounds |
| `#AD2534` | Crimson actions, accents, and the outlined Menu button |
| `#251C20` | Near-black text |
| `#E6EFE3` / `#205B40` | Documented-channel background and foreground |
| `#FFF6E0` / `#785000` | Warning background and foreground |
| `#F1EDEE` / `#59484F` | Neutral evidence state and muted text |

- `apps/web/src/components/Layout.tsx` owns the header, Option 3 R/check mark, skip link, API status, and footer. On desktop and mobile, the Menu button opens a right-aligned overlay, with Home linking to `/` and the current page highlighted. Selection, outside click, and Escape close the overlay. Escape returns focus to Menu. Verified administrators see Analytics, Usage logs and Admin in the menu; all enabled staff see Dataset. These links use client-side navigation to preserve the in-memory session. Staff sign in appears in the footer while signed out; signed-in staff see Staff workspace instead. `/staff/login` redirects verified admins to Recovery and developers to Dataset, replacing the login history entry.
- `PageHero.tsx` and `EvidenceIcon.tsx` provide the hero and icons. `assets/reliefcheck-mark.svg` redraws the supplied logo. `assets/evidence-hero.webp` is the standalone ImageGen cutout from the supplied magnifier references, shared between Ask and Compare.
- `styles.css` owns the system font stack, editorial headings, cards, labels, forms, buttons, focus ring, and responsive grids. At 48 rem the main card grids and appeal panels stack. The Ask form comes before artwork. Comparison scrolls horizontally within its labeled region. `features/appeals/EvidenceBadge.tsx` pairs status text and icon. The documented badge is 28 px tall on one line and can expand for wrapped text.

## Routes and API behavior

US03/US09 additive contract: `POST /api/v1/chat` accepts optional `evidenceOnly: true`. It runs the same scoped retrieval, capacity limits and epoch recheck with generation disabled, and tags the response `evidenceOnly: true`. Only already-public reviewed passages are returned. Normal browser requests remain unchanged. This supports independent retrieval evaluation without copying a privileged database credential into an API runtime; Conor/Kelechi's chat contract and Anson's retrieval boundary retain their existing ownership.

Every response below uses the current shared contract. API failures use `errorEnvelopeSchema`; `lib/api.ts` parses API errors and reports network or unreadable response failures through the callers' existing handling.

| Route and files | Controls, API, and displayed fields |
| --- | --- |
| `/` · `pages/ChatPage.tsx`, `features/chat/chatApi.ts` | The disaster selector reads `GET /api/v1/disasters` with `disastersResponseSchema`, using returned `id` and `name`. Examples fill the question field. Ask sends a UUID, selected `disasterId`, trimmed `question` (1–2,000 characters), and no forced mode hint to `POST /api/v1/chat` using `chatRequestSchema`. `chatResponseSchema` supplies the answer status, `claims[].text` and `citationIds`, `citations`, `limitations`, and snapshot metadata. On returning to the tab, `GET /api/v1/corpus/snapshot` checks release/epoch and the server-provided validity horizon marks expired eligibility. URL/legitimacy requests use deterministic appeal review before any explanation. Optional `appealReview` reuses the appeal result components; raw submitted links remain non-clickable. |
| `/sources/:sourceVersionId` · `features/sources/CitationList.tsx`, `features/sources/sourceApi.ts`, `pages/SourcePage.tsx` | Claim references jump to their exact cards. Cards use citation title, locator, excerpt, nullable publication date, review timestamp, and original source URL when valid. For a private original, the public-excerpt link carries `releaseId` and `epoch` to `GET /api/v1/sources/:sourceVersionId`. `sourceEvidenceResponseSchema` supplies checked source identity and snapshot plus title, dates, and public excerpts. |
| `/appeal` · `pages/AppealPage.tsx`, `features/appeals/appealApi.ts` and `AppealResultView.tsx` | The US13 route renders the appeal form when disaster data is available. It uses the shared disaster client and sends `requestId`, `disasterId`, and `input` (1–4,000 characters) to `POST /api/v1/appeals/review` with `appealReviewRequestSchema`. `appealReviewResponseSchema` supplies the snapshot, aggregate status and reasons, target and match records, match scope, historic/retracted and conflict context, and citations. Record and source publication dates and review timestamps are displayed separately. Submitted targets are plain text. **Explain this result** sends the original input, expected snapshot and context hash only when clicked; failure preserves the deterministic review. Applicable warning/official conflicts use the published-warning status with both records and no destination endorsement. |
| `/compare` · `pages/ComparePage.tsx`, `features/channels/channelApi.ts` | Loads disasters and reviewed channels from `GET /api/v1/channels?disasterId=…&needId=…&includeHistorical=…`. Filters are deterministic and show only current records by default. The user selects 2–4 campaign versions, then `POST /api/v1/channels/compare` validates same-disaster, same-release, distinct-organization rows before rendering supported needs, reviewed channel, source, dates, current/historical state, evidence and limitations. No Gemini call is made until **Summarize comparison** is clicked. The complete table, citations and snapshot remain available when its optional explanation fails. Input changes abort/fence prior table and explanation work. |
| `/about` · `pages/AboutPage.tsx` | Static review steps and the three US13 evidence statuses. No page-specific API request. |

### Loading, empty, errors, and stale evidence

- The shared status banner uses `GET /api/v1/health/live` and `livenessSchema` with bounded wake-up retries and a manual retry. Liveness can succeed while the database or reviewed corpus is unavailable.
- Ask and the Appeal form wait for a valid disaster list. An empty list or request failure keeps the form unavailable and offers **Retry disaster list**. Ask separates an answer with insufficient evidence or source excerpts from an API failure. It preserves the question for resubmission and flags a returned answer from an older release, an unpublished release, or an unconfirmed snapshot. Changing the disaster discards the old answer.
- The Appeal form shows idle, loading, result, or error feedback in the evidence panel. Submission errors keep the input available for resubmission. Input or disaster changes cancel in-flight work and clear the result. Returning to the tab clears a prior result so the user can submit against current evidence. A service error and a successful insufficient-evidence response have different states. Conflicts, expired or historical records, and multiple targets retain the backend reason and per-target context.
- The source page revalidates when the tab becomes visible and clears old excerpts during the check. Missing sources, unavailable infrastructure, and changed snapshots have distinct messages. For a changed snapshot, reopen evidence from a fresh answer.

## Administrator workflows

Performance uses the current verified administrator session to fetch real `/api/v1/admin/metrics`, with time windows, loading, error/retry and role-denial states. Operational status reads `/api/v1/admin/operations` for measured capacity, shared provider reservations/cooldowns and maintenance status. Sign-out hides prior session data.

Analytics resolves disaster labels through the public disaster client. If a name is unavailable, its distinct event ID remains visible rather than incorrectly calling a known event retired. Generation fallback logs use bounded `GENERATION_*` error categories to distinguish quota, timeout, provider and validation failures; HTTP 200 excerpt responses remain degraded responses, not HTTP infrastructure failures. No provider error text or generated content is logged.

Usage logs offers bounded retention batches through `/api/v1/admin/maintenance`; uncertain retries preserve the request UUID. Recovery offers typed `ARCHIVE` confirmation and an expected epoch through `/api/v1/admin/releases/archive`, preserving two complete releases and active jobs. All three routes are protected by backend administrator checks. See the [operations handoff](remaining-stories-handoff.md).

## Pending acceptance and local verification

- **Chat and sources.** Express wires the published-corpus repository when Postgres is configured. Live success needs a reachable database and a published reviewed release. Generated answers also depend on configured Gemini and confirmed free-tier quota. Lexical retrieval and excerpt fallback can work with reviewed data and without generation. Kelechi owns US03; Conor owns US02 and US04.
- **Appeal.** Conor owns US13. The expanded release now contains three reviewed campaigns and a historical warning. Hosted exact-match, changed-query, lookalike, multi-target and disaster-isolation checks passed. See the [live acceptance record](verification/2026-12-04-live-acceptance.md); conflict/retraction/expiry edge cases remain explicitly isolated tests.
- **Comparison.** Anson owns US14 and Conor reviews the UI. The active release has two distinct Jamaica organizations; hosted need filtering, comparison and optional explanation were verified. Valencia has one reviewed organization, so it cannot supply a two-organization comparison.
- Run `npm run dev` and open the Vite output URL for the public app. On that development origin, open `/test/visual-preview/?page=appeal`, `?page=compare`, or `?page=chat` using the same preview path. Enter `example.org` on the Appeal preview for the compact documented-channel badge. The preview is labeled synthetic, responds locally, and is excluded from the production entry.
- Run `npm run build`, `npm run check`, and `npm run dataset:typecheck`. The frontend suite covers navigation-related presentation, example inputs, contract errors and citation behavior. Browser checks should include the real unavailable states and the populated fixture states.

December 4 live acceptance found internal evidence and home feature links performing full navigations. These routes now use React Router links so normal in-app navigation preserves the verified in-memory staff session. External source links still open separately. Dataset intake clears the previous source's selected file and webpage, and enables webpage queueing only for an approved URL matching the saved provenance URL.
