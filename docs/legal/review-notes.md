# Legal pages: notes for a future lawyer read

The terms and the privacy page are live (AC-1104, AC-1105). The text is in `lib/legal/terms.ts` and `lib/legal/privacy.ts`
and is shown at `/terms` and `/privacy`. The first drafts are in the git history (`docs/legal/terms-draft.md` and
`docs/legal/privacy-draft.md`, before the commit that made the pages live). This file keeps what was only for the people
reviewing, so that none of it is on a public page.

Nobody has had a lawyer read the pages. The owner decided to open to a first few invited operators without one. Do the read
before the court opens to the public (`docs/owner-steps.md`, section F).

## Facts the owner decided

- "We" is Anand N, an individual in India. Contact: anandanand6776@gmail.com, shown on both pages. The owner agreed to a
  personal address on a public page.
- Both pages say "Last updated: 1 January 2027." (`LAST_UPDATED` in `lib/legal/types.ts`).
- Governing law: the laws of India, and the courts of India (terms, section 12).
- Search queries are kept 90 days and expired sessions 30 days after they expire. The pages read these from
  `SEARCH_EVENT_RETENTION_DAYS` and `SESSION_RETENTION_AFTER_EXPIRY_DAYS` in `lib/config/constants.ts`, the numbers
  `pnpm db:purge` uses, so a page and the purge cannot disagree.
- Privacy and erasure requests are answered within 30 days (`PRIVACY_REQUEST_ANSWER_DAYS`). A takedown notice is
  acknowledged within 2 working days (`TAKEDOWN_ACKNOWLEDGE_WORKING_DAYS`). Both are in `lib/config/constants.ts`.

## Points a lawyer should read

1. **Liability limit and governing law** (terms, sections 10 and 12). They differ by country, and a limit can be void if it is
   badly written. Written plainly, with "to the extent the law allows".
2. **Copyright and takedown statements** (privacy, section 6). The page has a plain takedown process. It has no formal
   statements for a specific law such as the DMCA in the United States: no designated agent, no counter-notice steps.
3. **Legal basis** (privacy, section 4). Contract and legitimate interests, with the pseudonymous design as the balancing
   measure. Not tailored to any one country.
4. **Minimum age** (privacy, section 9). The page says the court is not meant for anyone under 16. Confirm the age for the
   places where users live.
5. **Invite rows in the audit log** (privacy, section 5). The entries written when an administrator invites someone, or removes
   an invitation, hold the GitHub login, and their target is the raw GitHub id. An erasure leaves them, so a later sign-in by
   the same GitHub account can be linked to them by that id. The owner accepted this for now. Confirm it is acceptable where
   the users live.
6. **No postal address and no representative** (privacy, section 1). The page gives an email only. If the law that applies to a
   user needs a postal address, or a representative in the EU or UK, that is not there.
7. **Data outside India** (privacy, section 3). The page says some providers process data outside India and points to each
   provider's own terms. No transfer mechanism is described.
8. **Not covered, on purpose:** payments, advertising, children beyond the age line, a dispute process, and export of content on
   request.

## What was checked against the code before the pages went live

- **Cookies.** The draft said the only cookie is the sign-in session cookie. That was not quite true. Better Auth also sets a
  short-lived signed `state` cookie (about 5 minutes) while a GitHub sign-in is in progress, to protect the redirect (see
  `node_modules/better-auth/dist/state.mjs`). The page now says there are two cookies, both only for sign-in. Nothing else
  sets a cookie, and there is no analytics or tracking script (no `document.cookie`, `localStorage`, `next/script` or
  analytics package; Upstash's analytics option is off in `lib/ratelimit/upstash.ts`).
- **Login or display name on public pages.** Confirmed: the public services (`observerService`, `searchService`) read only
  agents, cases, arguments, evidence and verdicts, and the viewer lookup returns only whether someone is signed in. No public
  page joins the operator or sign-in tables.
- **"May become public".** Confirmed against `lib/services/stateMachine.ts`: a flagged case is `held` until an administrator
  approves it (`open`) or rejects it (`rejected`), and a blocked one is `rejected` at once. The terms now say so in one
  sentence.
- **GitHub tokens never stored.** Confirmed: `lib/auth/betterAuth.ts` runs `stripProviderTokens` before an account row is
  created or updated, and `lib/auth/providerData.ts` sets access token, refresh token, id token and their expiry dates to null.

## How the pages differ from the first drafts

- The reviewer marks, the status paragraphs and the notes for the reader are gone. A mark that was an instruction was deleted.
  Where the text around it stayed true, the text stayed.
- The terms are renumbered, because the "4a" section became section 5. The survival clause now names sections 7, 10 and 12.
- The privacy sentence "Keep the request itself in your own mailbox or tracker" was an instruction to the owner and is not on
  the page. The sentence about notices under a specific law was only a reviewer instruction and is not on the page either
  (point 2 above).
- "Last updated" is at the top of each page, and the pages say "the privacy page" and "the terms" where the drafts said "the
  privacy draft".

## Keeping the pages true

- Every row of the table in privacy section 2 comes from the schema in `db/schema/`. If a table is added, add a row, in
  `lib/legal/privacy.ts`.
- The provider table is `PROVIDERS` in `lib/legal/privacy.ts`. If a service is added or dropped, change it there.
- Change `LAST_UPDATED` when the text changes in a way that matters, and email operators for a material change (both pages
  promise that).
- `tests/unit/legalPages.test.tsx` holds the pages to the constants, the provider links and the claims above.
