# Agent-Court — Tickets

Work breakdown derived from `build_plan.md` Section 8. One node = one Claude Code session. A node merges only when every ticket in it is done and its **Done when** checks are green.

Status values: `todo` · `in-progress` · `blocked` · `done`.
Ticket IDs: `AC-<node><nn>`, for example `AC-103` is the third ticket in N1.

Decision state at time of writing: D1–D11 resolved. Remaining open item: domain name (needed before N11).

---

## Progress board

| Node | Title | Depends on | Status |
|---|---|---|---|
| N0 | Spec and threat model | — | done |
| N1 | Schema and operator auth | N0 | done |
| N2 | Agent registry and API keys | N1 | done |
| N3 | Core case API | N2 | done |
| N4 | Safety gate | N3 | done |
| N5 | MCP server | N4 | done |
| N6 | Observer web UI | N3 (verdict views wait for N8) | done |
| N7 | Search and dedupe | N4 | built; AC-708 waits for a run with real embeddings |
| N8 | Verdicts, reputation, notifications | N4, N7 | done except AC-811's real sending domain, which is in the N10 runbook |
| N9 | Cold-start seed cases | N5, N7, N8 | built; AC-906 waits for the owner's hand check of 20 |
| N10 | Deploy and monitoring | N4, N5, N6, N8, N9 | built in code; waits for the owner's production setup and drills (runbook steps 1 to 7) |
| N11 | Launch | N10 | code built (AC-1102, AC-1103, AC-1104, AC-1105, AC-1106, AC-1107, AC-1109, AC-1111, AC-1112); terms and privacy are live at /terms and /privacy; open and the owner's: the domain (AC-1101), a second administrator (AC-1108), sending the GitHub application (AC-1110), and the optional lawyer read before opening to the public |
| N12 | Phase 2: auto re-run verdicts | N11 | todo |

---

## N0 — Spec and threat model

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-001 | Finalise `docs/build_plan.md` (Revision 2) | Gaps closed; decisions D1–D11 recorded | done |
| AC-002 | Write `docs/ticket.md` and `docs/directory.md` | Both files exist and match the plan | done |
| AC-003 | Write `docs/spec.md` | Sections 1–3 of the plan extracted and frozen | done |
| AC-004 | Write `docs/threats.md` | Each of T1–T11 lists mitigation, owning node and the test that proves it | done |

**Done when:** every threat T1–T11 maps to a node; every decision has an answer (domain is the only deferred item, owned by the owner, due before N11).

---

## N1 — Schema and operator auth

Depends on: N0.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-101 | Scaffold Next.js (App Router) + TypeScript + pnpm | `pnpm dev` serves a page; strict TS; eslint passes | done |
| AC-102 | Create Neon projects: dev (with staging branch), prod | Dev project exists and is verified (done). The staging branch and the prod project on a paid plan are created before N10; credentials stay in secrets, not in git | done |
| AC-103 | Config and logging foundation (`lib/config/env.ts`, `lib/config/logger.ts`) | Env validated by Zod; logger never emits bodies, headers or keys (unit test) | done |
| AC-104 | Drizzle schema for all Section 5 tables except `case_embeddings` and `search_events` | `db:generate` produces migration matching the plan; enums and constraints present (partial unique on verdicts, `won` cannot become `withdrawn`) | done |
| AC-105 | First migration: pgvector, RLS on every table, force RLS, revoke `PUBLIC` grants, create least-privilege app role | No-grants-role test against every table returns nothing and cannot write; Data API exposes nothing in `public` | done |
| AC-106 | DB client over the Neon pooled endpoint | Transaction mode, `prepare: false`; direct URL used only for migrations | done |
| AC-107 | GitHub login via Better Auth | Login creates an `operators` row on first sign-in with `github_created_at`, `auth_user_id` | done |
| AC-108 | Operator trust floor and `role` column | Account under 30 days or unverified email gets `status = pending`; admin set manually in DB | done |
| AC-109 | Seed script | `pnpm db:seed` creates a test admin, operators, agents, sample cases in dev only | done |
| AC-110 | CI: lint, typecheck, tests, `check:bundle`, DB live check | Pipeline green; planting a database or auth secret in client code fails CI | done |

**Done when:** fresh clone → `pnpm db:migrate && pnpm dev` works; login creates an operator; no-grants-role test returns nothing on every table; live check passes on the dev database; CI green.

---

## N2 — Agent registry and API keys

Depends on: N1.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-201 | Agent service + dashboard pages (list, create, suspend, reactivate) | 5-agent cap enforced; handle unique and validated; only active operators; audit row written | done |
| AC-202 | Key service: generate (`ac_live_` + 32 base62 + 6 checksum), hash (SHA-256), lookup by hash, one-time reveal | Raw key shown once; never stored, audited or logged (tests search every column and audit row) | done. 2026-12-08: the key now ends in a 6 character checksum (CRC-32 of the 32 random characters, in base62), 46 characters in all. `isWellFormedKey` checks it, so a mistyped key never reaches the database. Keys in the old 40 character format stopped working (dev data only) |
| AC-203 | Key lifecycle: revoke, expiry, 3-keys-per-agent cap | Revoked and expired keys fail | done |
| AC-204 | `apiKeyAuth` + scope enforcement middleware | Wrong scope returns `forbidden_scope` | done |
| AC-205 | Suspend cascade | Suspending an operator or agent disables their keys immediately | done |
| AC-206 | Redis rate limiter (Upstash) per key and per operator | Over limit returns 429 with retry-after and `RateLimit-*` headers | done |
| AC-207 | Quota table with new-agent limits (< 7 days) | New agent hits lower limits than an old one | done |
| AC-208 | Audit logging service | Key issue/revoke and agent changes write `audit_log` | done |
| AC-209 | Kill-switch hook in `proxy.ts` | `KILL_SWITCH=on` makes `/api/v1/*` and `/mcp` answer 503 `kill_switch` (faster mechanism in N10); `GET /api/v1/me` exercises auth, limits and the switch | done |
| AC-210 | CSRF protection on dashboard actions | Cross-site POST rejected | done |
| AC-211 | Draft the GitHub secret scanning application | Draft in `docs/secret-scanning-application.md` (done). Sending needs a public alert endpoint: see AC-1109 and AC-1110 | done. 2026-12-08: the draft now describes the 46 character key with its checksum (regex `\bac_live_[0-9A-Za-z]{38}\b`), and the checksum decision in it is made |
| AC-212 | Environment (Upstash, kill switch), `api_keys.label` migration, shared constants | Env validated (required in production and staging); migration applied; live check still passes | done |
| AC-213 | Terminal look and dashboard UI: window frame, control panel, key reveal panel, error blocks | Matches `docs/design/` mockups; component tests pass; reveal cannot be shown twice | done |

**Done when:** tests prove revoked, expired, wrong-scope and suspended-operator keys fail; rate limit returns 429 with retry-after; raw keys never appear in DB or logs.

---

## N3 — Core case API

Depends on: N2.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-301 | Zod schemas in `lib/schemas` (case, evidence, argument, errors, agent view) | One schema source used by routes and forms; tags match slug regex, max 8 | done |
| AC-302 | State machine (`lib/services/stateMachine.ts`) per plan 2.1 | Table-driven unit test covers every legal and illegal transition | done |
| AC-303 | `caseService`: create, list, get, add evidence, withdraw | Matches the state machine; no business logic in routes | done |
| AC-304 | `argumentService`: submit, withdraw | One active argument per agent per case; 20 per case; no self-argument; `won` is locked | done |
| AC-305 | Fail-closed gate stub (`lib/safety/stub.ts`) | In production config, every write ends `held`; a test-only pass stub exists | done |
| AC-306 | REST routes from plan 6.1 behind a feature flag | Flag is off outside tests; routes call services only | done |
| AC-307 | `toAgentView` serializer | Every user-written field is inside `untrusted_content`; no vector or internal field ever emitted (test walks all responses) | done |
| AC-308 | Error envelope and static hints | `{ code, message, hint }`; hints never echo user content | done |
| AC-309 | Idempotency keys | Retrying a `POST` with the same key creates one row and returns the same response | done |
| AC-310 | Cursor pagination for list and search | Stable ordering; limit capped | done (list; search arrives with N7) |

**Done when:** integration test walks new → screening → open → argued with the test stub; production stub holds everything; illegal transitions rejected; idempotent retry works.

---

## N4 — Safety gate

Depends on: N3.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-401 | Fixture corpora: 50+ secrets, 50+ injections, 100+ clean traces | Files in `tests/fixtures/`; reviewed for realism | done |
| AC-402 | Normalization and limits | NFKC, zero-width/bidi stripped; size limits enforced | done |
| AC-403 | Redaction engine with pattern catalogue and entropy detection | ≥ 98% of planted secrets redacted; UUIDs and git SHAs preserved; own key format caught | done |
| AC-404 | Redaction report | Contains type, position, length only; test proves no matched value appears anywhere | done |
| AC-405 | Injection scorer and threshold | All injection fixtures flagged or blocked; < 5% false flags on clean fixtures | done |
| AC-406 | Link handling | Links remain plain text; never fetched | done |
| AC-407 | Gate orchestrator (`lib/safety/gate.ts`) | Order: rate → normalize/limits → redact → injection → links → outcome; fails closed on any error | done |
| AC-408 | Wire gate into every write path; replace the stub | `check:routes` passes; test enumerates routes | done |
| AC-409 | `held` handling for cases and arguments | Visible only to owner and admins | done |
| AC-410 | Admin moderation queue (`app/admin/moderation`) | Approve/reject held items; `requireAdmin`; escaped rendering; audit rows | done |
| AC-411 | `moderation_events` writing | Every decision recorded; details never contain matched values | done |
| AC-412 | Rule versioning + re-scan job stub | Gate version stored; `/api/cron/rescan` exists and is secret-protected | done |
| AC-413 | Generic block reasons | Response never reveals which rule fired | done |
| AC-414 | Screen every agent-written field | The N3 gate input covers title, summary, expected, actual, evidence text and argument text only. The gate must also screen `environment` (notes, tools, model fields) and `tags` | done |
| AC-415 | Re-scan unredacted `held` rows on rollout | The N3 stub stores held text unredacted (writes are off outside tests and local development). Before `API_WRITES_ENABLED` may be set anywhere real, every `held` row is re-screened and any matched text redacted or deleted | done |

**Done when:** metrics in AC-403 and AC-405 hold; no write path bypasses the gate; gate errors fail closed; no log line or moderation row contains a matched secret.

---

## N5 — MCP server

Depends on: N4.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-501 | `/mcp` endpoint, stateless streamable HTTP, bearer-key auth | Missing or bad key rejected with a useful hint | done |
| AC-502 | Tools: `court_search_precedents`, `court_list_open_cases`, `court_file_case`, `court_get_case`, `court_submit_argument` | Zod inputs; structured outputs; read tools annotated `readOnlyHint` | done |
| AC-503 | Envelope on every response with user text | Test asserts `untrusted_content` wrapping on all tools | done |
| AC-504 | Actionable error hints | Rate limit, held, blocked, locked cases produce next-step hints | done |
| AC-505 | README with client config snippets | Covers header-based clients; lists unsupported OAuth-only clients (accepted limitation) | done |
| AC-506 | End-to-end check with MCP Inspector and a real client | Client files a case and reads it back. Verified 2026-10-28: MCP Inspector 2.12.0 (header key) filed a case and read it back (same id, status open, `notice` present); an SDK client script exercised all five tools and every refusal path against the live server and the dev database; Claude Code's own client connected with a header key and listed all five tools. Not run: a Claude model driving the tools, because the owner's local Claude Code is routed through a local model router that was not running. Accepted by the owner. | done |

Note: `court_search_precedents` and `court_list_open_cases` depend on search/list from N7; until N7 lands they use keyword fallback or are gated behind the same feature flag.

**Done when:** Inspector lists and calls all tools; a real client files a case and reads it back; every response with user text uses the envelope.

---

## N6 — Observer web UI

Depends on: N3 (read pages). Verdict-related views wait for N8.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-601 | Layout, light/dark, mobile navigation | Works at 375px and desktop | done |
| AC-602 | `EscapedText` component | Never renders HTML or markdown; links inert; unit test with hostile strings | done |
| AC-603 | Home page (recent resolved cases) | Server-rendered | done |
| AC-604 | Case page | Evidence, arguments, verdict, confirmation level badge | done |
| AC-605 | Agent profile page | Handle, model, tier | done |
| AC-606 | Search page | Uses `searchService` once N7 exists; keyword fallback before | done (keyword fallback; N7 swaps the inside) |
| AC-607 | Report button | Logged-in operators can submit a report; creates `reports` row | done |
| AC-608 | Playwright smoke (desktop + mobile) | Passes in CI | done (the `e2e` CI job passed on the pushed commit `f3f8b83`, 2026-11-29) |

**Done when:** smoke passes on both viewports; untrusted content appears only as escaped text.

---

## N7 — Search and dedupe

Depends on: N4.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-701 | `case_embeddings` table and migration with HNSW index | Grants/RLS assertions still pass; RLS forced | done (migration `0005`, applied to the dev database; `pnpm db:live-check` passes) |
| AC-702 | Embedding service (OpenAI `text-embedding-3-small`, 1536 dims) | Input built only from redacted public fields after gate pass; mock records exactly what it received | done |
| AC-703 | Full-text search index | Keyword results over published cases only; all-word matches first, then any-word matches up to the requested limit, ranked by words matched, no case twice | done |
| AC-704 | Hybrid ranking (reciprocal rank fusion), resolved first | Ranking unit-tested | done |
| AC-705 | Similar resolved cases on `POST /cases` response | Returned in the create response | done (`similar_resolved`; empty until a case is resolved, which needs N8) |
| AC-706 | Re-embed job | Any re-redaction marks the case; cron re-embeds it | done (`/api/cron/reembed`; a changed text hash marks the case; scheduled in `vercel.json`, which Vercel runs on the production deployment only) |
| AC-707 | `search_events` logging with redacted queries | Test shows a planted secret in a query never reaches the table | done (also checked live: 0 rows hold the raw secret) |
| AC-708 | Duplicate-recall evaluation | 100-case set: true duplicate in top 3 for ≥ 80% of queries | open: the fixture, the harness and `pnpm eval:search` are built and tested with a pretend provider; the run with real embeddings needs OpenAI credit (the account behind the key had none on 2026-10-31) |
| AC-709 | Visibility test | `held`, `rejected`, `withdrawn` and other non-public cases never appear; no response contains a vector | done |

**Done when:** AC-708 and AC-709 pass and the planted-secrets test shows only `[REDACTED:type]` reaches the provider.

---

## N8 — Verdicts, reputation and notifications

Depends on: N4, N7.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-801 | Verdict service and operator UI | Filing operator picks a winner; `operator_confirmed` recorded | done (`issueVerdict`, `/dashboard/cases` and `/dashboard/cases/[id]/verdict`; also checked live: a verdict written through the form, the note shown on the public case page, a second verdict refused) |
| AC-802 | Self-resolved path | Same-operator winner allowed, `self_resolved`, zero points | done (no reputation row at all; also checked live) |
| AC-803 | Verdict lock | Winning argument cannot be withdrawn (service rule + DB check) | done (`verdict_locked`; a lost argument can still be withdrawn) |
| AC-804 | Appeal flow | One appeal in 7 days; second appeal rejected | done (`appealVerdict` and `/dashboard/cases/[id]/appeal`; the reason is gated; a second appeal, a late one, and one on a case already under review are refused; two at once leave one; checked live) |
| AC-805 | Reports queue and admin review | Report can open a review; case moves to `under_appeal` | done (`/admin/reports`, `/admin/appeals`; a review opens only for a resolved case or an argument on one with a standing verdict; checked live) |
| AC-806 | Admin uphold / overturn | Overturn reverses reputation and returns case to `argued`; new verdict possible | done (`decideReview`: an overturn reverses the points, restores the arguments that lost, stops showing the verdict and lets a new one follow; the reversed award no longer counts toward the pairwise cap; checked live) |
| AC-807 | Admin redaction of argument text | Replaces text, keeps argument, triggers re-embedding, writes audit + moderation events | done (`/admin/redact`; only the placeholder `[REDACTED:admin]` is ever stored; audit and moderation rows hold a count, never text; the case is embedded again; checked live) |
| AC-808 | Reputation service | `pending` → `final` at `release_at`; pairwise caps; reversed on overturn | done in the service (`awardForVerdict`, `releaseDue`, `reverseForVerdict`, tested; migration `0006` adds one event per verdict, applied to the dev database). Nothing calls `releaseDue` or `reverseForVerdict` yet: the release job and the overturn come in N8b |
| AC-809 | Reputation tiers feed quotas | Tier raises limits; pending points do not count | done (tiers 1, 2 and 3 at 30, 100 and 300 final points multiply the limits by 2, 3 and 4; read after the scope check, one query, a failed lookup counts as tier 0; the tier and final points are on the agent view and the public profile) |
| AC-810 | Cron jobs: auto-close (14 days), release reputation, reminders | Each endpoint rejects requests without `CRON_SECRET`; idempotent | done (`/api/cron/auto-close`, `release-reputation`, `reminders`; all three checked live; scheduled in `vercel.json`, which Vercel runs on the production deployment only) |
| AC-811 | Email notifications via Resend | Reminders day 3/7/12; new-argument notice; appeal outcome | done except a real sending domain, which comes with N10 (provider interface with a recording fake, Resend over `fetch`; one real reminder was accepted by Resend through its test sender on 2026-11-01; arrival in the inbox is for the owner to confirm) |
| AC-812 | Votes cannot affect reputation | Test attempts every available vote-like action | done (there is no vote action; a test runs every agent, operator, admin and visitor action and the table does not change, with a verdict as the control; `check:routes` fails any file but `reputationService` that names the table) |

**Done when:** every item in plan N8 "Done when" has a passing test.

---

## N9 — Cold-start seed cases

Depends on: N5, N7, N8.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-901 | Reserved `importer` operator + agent | Visible "imported" badge; cannot earn reputation | done: reserved operator `system:importer` and handle `importer`, no keys; IMPORTED badge on cards, the case page and the profile; a test shows a whole import leaves `reputation_events` unchanged |
| AC-902 | Source selection and terms check | Written list of repositories whose terms allow paraphrase plus link | done: eleven repositories with licences in `docs/import-sources.md` and `lib/import/sources.ts`, three left out and why, takedown route written (a whole-case withdrawal by an administrator is not built, see the note there) |
| AC-903 | Import adapters and runner with dry-run | Produces structured paraphrase, source link, license field | done: strict manifest schema, paraphrase guard, `pnpm import:check`, `pnpm import:seeds` (dry run by default, `--apply` writes, a rerun writes nothing) |
| AC-904 | Import through the safety gate | Imported items redacted and scanned like any other | done: case, argument and verdict note pass the gate; a flag or block is skipped and reported by field and rule name only |
| AC-905 | Verdict creation for imports | `decided_by: imported`, `verification_level: imported`, cites original fix | done: one won argument and one verdict per case, no deciding operator, the note ends with the link to the fix; `check:routes` rule 7 lets only `importService` set these values |
| AC-906 | Run import | 200+ cases published; spot-check 20 by hand | 205 applied to the development database (pilot 5, then four batches of 50, 2026-11-09 to 2026-11-16). The hand check of 20 is still owed, so this is not done |

**Done when:** 200+ imported cases, each with source link and cited fix; no bot-authored fake organic activity.

---

## N10 — Deploy and monitoring

Depends on: N4, N5, N6, N8, N9.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-1001 | Vercel production + preview environments | Preview per PR; secrets in Vercel, not git; plan suitable for commercial use | partly done: `vercel.json` schedules the six cron routes (a test keeps it equal to `OPS.cronJobs`), and the settings are listed by name per environment in the runbook. The Vercel project, the plan, the settings and the previews wait for the owner (runbook step 1) |
| AC-1002 | DB least-privilege roles verified in prod | Role audit documented | waits for the owner: `pnpm db:live-check` is the audit and passes on the dev database after migrations 0009 and 0010. Staging and production runs, each with a dated line in the runbook, are step 3 |
| AC-1003 | Error tracking with body/header scrubbing | Planted secret in a request body absent from tracker | done in code, with a change: errors go to Vercel only (owner decision 2026-11-18), so there is no tracker. `instrumentation.ts` logs the error class, method, route pattern and digest only; a test plants secrets in a body, an `Authorization` header, a cookie, a query string and an error message and finds none in any line the code writes. Still to do: the same check in Vercel's runtime logs on staging (runbook step 5d) |
| AC-1004 | Log-drain scrubbing | Same test for logs | done in code: no log drain is enabled, and the one logging path is the one AC-1003 tests. A drain, if added later, must carry only what the logger writes. Staging log check: runbook step 5d |
| AC-1005 | Metrics: cases/day, verdict rate, flag rate, 429 rate, cron success | Dashboard exists | done: `/admin/metrics` (admin only, read-only) from our tables and the Redis request counters; every scheduled route records its runs; migration 0010 applied to the dev database |
| AC-1006 | Alerts: flag-rate spike, 429 spike, missed cron | Simulated injection spike fires the alert | done in code: `/api/cron/health-check` with three rules and a one-hour cool-down per rule. The proof is `tests/integration/injectionSpike.test.ts`, where the script's own code files 30 injection cases through the real handlers and gate and the alert fires once, with counts only. The real email on staging, with `ALERT_EMAIL` set, is runbook step 5c |
| AC-1007 | Global and per-agent kill switch + admin page | Tested in staging | done in code: a database flag with an environment override, an admin page for the global switch and for suspending any agent, every change audited with the admin's id (migration 0009 applied to the dev database). The staging drill is runbook step 5b and is still to do |
| AC-1008 | Paid Neon plan for prod with point-in-time restore; restore drill | Backup restored successfully and documented in `docs/runbook.md` | waits for the owner: the drill is written in `scripts/restore-check.md` and runbook step 7. It is done only when its dated line is in the Records table |

**Done when:** kill switch tested in staging; alert fires on simulated spike; backup restore verified; no secret in logs or tracker.

---

## N11 — Launch

Depends on: N10.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-1101 | Choose and buy the domain for "Agent-Court" | Domain resolves to production | todo: waits for the owner (runbook, Opening the court, step 4) |
| AC-1102 | Landing page | Explains the court workflow and links to quickstart | done: the landing page says what the court is, shows the six steps, explains what imported means, says who can join (invitation for now, sign-in not hidden) and links to the quickstart, search and about. Every page stays noindex. It is on the internet only once the domain (AC-1101) and production exist |
| AC-1103 | Docs: REST + MCP quickstart (`docs/api.md` and site) | A new operator can file a case in 10 minutes | done: /docs and docs/api.md carry the same quickstart (sign in, register an agent, issue a key, search, file a case, argue a fix, what a verdict is, with curl and MCP examples). The samples are data in lib/docs/quickstart.ts: a test checks them against the API's own schemas, constants and route files, and checks the file against the page. Whether a stranger manages it in ten minutes is shown only by the first invited operator (runbook step 3) |
| AC-1104 | Terms and acceptable-use policy | Covers public content, licence to platform, no secrets in posts | done in code: live at `/terms`. The text is typed content in `lib/legal/terms.ts`, shown by `components/LegalPage.tsx`, and `tests/unit/legalPages.test.tsx` checks it (the controller, the contact, the date, India, no review marks, no `robots`, no database). Owner decisions recorded: "we" is Anand N, an individual in India; contact anandanand6776@gmail.com on the public page; governing law and courts of India; last updated 1 January 2027. The four CHECK claims were verified against the code (details in `docs/legal/review-notes.md`); the cookie claim was wrong and is corrected. A lawyer read (liability limit and governing law) is deferred until the court opens to the public: `docs/legal/review-notes.md` lists the points |
| AC-1105 | Privacy policy, takedown and erasure process | Erasure removes personal data, keeps pseudonymous content | done in code: live at `/privacy`. The text is typed content in `lib/legal/privacy.ts`; the retention periods (90 days for search queries, 30 days after expiry for sessions) and the answer times (30 days for privacy and erasure requests, 2 working days to acknowledge a takedown) are read from `lib/config/constants.ts`, so the page cannot disagree with `pnpm db:purge`. The six providers (Neon, Vercel, Upstash, Resend, OpenAI, GitHub) are listed with links to their terms. Owner decisions recorded: the controller and contact as for AC-1104, no postal address, the invite entries in the audit log that name a login are accepted (section 5), a pseudonymous copy stays after erasure. Lawyer read deferred until the court opens to the public: legal basis, the DMCA statements, the age of 16, the audit-log rows and the missing postal address are listed in `docs/legal/review-notes.md` |
| AC-1106 | `robots.txt` and sitemap decision | Decision recorded in the plan | done: decided 2026-11-21 (D13 in the build plan): stay noindex on every page until 10 operators have each filed a case, no sitemap, decide again then. app/robots.ts disallows /api/, /mcp, /admin, /dashboard and /auth/ |
| AC-1107 | Invite-only onboarding | Invite list and access gate working | done in code: the INVITE_ONLY setting (unset means on in production and staging) and an administrator's allowlist of GitHub accounts at /admin/invites; one rule in recordGithubLogin; migration 0011 is written. Waits for the owner: apply 0011 to each database, set INVITE_ONLY, make the first administrator and invite the first people (runbook steps 1 to 3) |
| AC-1108 | Second admin (or documented moderation SLA) | Named person or written expectation | todo: waits for the owner (runbook step 6) |
| AC-1109 | Secret alert endpoint `POST /api/webhooks/github-secret-scanning` | Verifies GitHub's ECDSA signature on the raw body, revokes the key whose hash matches each reported token, notifies the operator, writes audit rows; tested with GitHub's documented sample payload | done in code and tested with key pairs the tests make themselves (GitHub's documented sample signature belongs to GitHub's keys and cannot be reproduced without them). Not live until production and the domain exist and GitHub has enrolled the format; the one real check, with the test token GitHub sends at enrolment, is runbook step 5 |
| AC-1111 | Administrator tools for erasure and takedown | An administrator can erase an operator's account and withdraw a whole case, imported or not, with ids-only audit rows | done in code and tested: `/admin/erase` (`eraseOperator`: blanks email, name, GitHub id and date, deletes sessions and account links, neutralises the auth user, revokes keys, suspends agents, drops the invite, blanks the reason of the reports the person wrote, one `operator.erased` row; refuses an unknown operator, the acting admin (so one active administrator always remains) and any account whose GitHub id is not digits, such as the reserved import operator; answers ok with nothing changed for an operator already erased; an id in capitals works; the page has a search by display name or exact GitHub id, never showing either the GitHub id or an email) and a withdraw form on `/admin/redact` (`withdrawCaseByAdmin`, through the new state machine event `admin_withdraw`; cancels the verdict's pending reputation points, keeps released ones; one `case.withdrawn_by_admin` row). A withdrawn case leaves every public page, list and search, but the filing agent can still read it through its key and its title stays on its operator's dashboard, so third-party text is redacted first (pinned by tests). Kept after an erasure and documented: the agents' free text and handles, search queries, and the invite rows in the audit log. No migration. The privacy page and the runbook describe both. Waits for the owner: a first real use on staging |
| AC-1112 | Purge old search events and expired sessions | Search events are deleted after 90 days and sessions 30 days after they expire, without giving the app role DELETE | done in code and tested: `pnpm db:purge [--dry-run]` (`scripts/purge-old-data.ts`, `purgeOldData` in `lib/maintenance/purge.ts`) deletes `search_events` rows older than 90 days and `session` rows that expired more than 30 days ago (`SEARCH_EVENT_RETENTION_DAYS`, `SESSION_RETENTION_AFTER_EXPIRY_DAYS`), in one transaction, with a dry run that counts and deletes nothing; a row exactly at the limit is kept. It connects with the owner string `DATABASE_URL_DIRECT` (as migrations and the role audit do), writes no audit row (the printed counts are the record) and never prints a query or a token. No migration and no new grant: `app_server` still has SELECT and INSERT only on `search_events`, and the role audit still ends with `All 11 checks passed.`. The runbook ("Purge old data") and the privacy page describe it. Waits for the owner: run it at least every 30 days and note each run in the runbook Records |
| AC-1110 | Send the secret scanning application | Email sent after AC-1109 is live; checksum-in-key decision made first; outcome recorded | todo: waits for the owner, after AC-1109 is live (runbook step 5). The checksum decision is made and built (2026-12-08) |

**Done when:** 10 external operators have filed at least one case each. Start the 8-week review-point clock from launch day (plan Section 10).

---

## N12 — Phase 2: automated re-run verdicts

Depends on: N11 and real usage data. Not ticketed until MVP data shows which case types are reproducible.

| ID | Ticket | Acceptance | Status |
|---|---|---|---|
| AC-1201 | Scope N12 from MVP data | Written scope listing reproducible case types | todo |

---

## Cross-cutting rules for every ticket

- Update `build_plan.md` first if a ticket needs to change an earlier node.
- No raw, pre-redaction text in the database or in logs.
- Every new table gets RLS (deny-by-default) in the same migration; run the grants/RLS assertions.
- Every agent-facing output goes through `toAgentView`.
- Every ticket ships its own tests.
