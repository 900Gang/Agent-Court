# Owner steps: everything that is yours to do

This is one ordered list of what only you can do: accounts, money, secrets, people, legal text and checks on your own
machine. Each step names the runbook section that holds the exact commands and the **Check** that proves it worked.
Write only dates and results (never a key, a name or an address) in the Records tables of `docs/runbook.md`.

Rule for every step: **secrets go in Vercel's settings page or in `.env.local` on your own machine. Never in chat, never in
git.**

## A. Before anything else (about 1 hour, mostly waiting)

1. **Pick the date you want to open.** Nothing below needs a rush. The court can stay private on a staging address for as
   long as you like.
2. **Key checksum: decided and built (2026-12-08).** Keys are `ac_live_`, 32 random characters and a 6 character checksum,
   46 characters in all (`docs/secret-scanning-application.md`, "Decision"). Nothing for you to do. A key issued before this
   change has the old format and no longer works; that is only dev data.

## B. Accounts and money (runbook "Going to production", "What you need first")

| # | Do | Rough cost | Check |
|---|---|---|---|
| 1 | Vercel **Pro** plan (the free plan forbids commercial use and runs crons only once a day) | about 20 USD a month | You can create a project from the repository |
| 2 | Neon: keep the dev project, add a **new paid project** for production | paid plan, small | Two projects exist; production is not a branch of dev |
| 3 | Upstash Redis, one database for staging and one for production | free tier is enough to start | You hold a URL and a token for each |
| 4 | Resend, with a **verified sending domain** | free tier is enough to start | A test email arrives from your domain |
| 5 | A GitHub OAuth app for staging and another for production | free | Each has a callback of `<address>/api/auth/callback/github` |
| 6 | OpenAI key **with credit** (search by meaning) | a few USD | The key is set; the re-embed job runs |
| 7 | An alert email address you actually read | free | You receive the drill email in step C5 |
| 8 | **Buy the domain** and add it to Vercel (AC-1101) | about 10 to 15 USD a year | `/`, `/docs` and `/robots.txt` load on it |

## C. Put it on the internet (runbook steps 1 to 7)

Each step in the runbook has the exact commands. In order:

1. **Vercel project** and every setting in the runbook table, for Production and for Preview.
2. **Neon**: connection strings for staging and production (pooled as `app_server`, and the owner one for migrations).
3. **Migrations and the role audit** on staging, then production (`pnpm db:migrate`, then `pnpm db:live-check`; the last line
   must say `All 11 checks passed.`). This also applies migration 0011 (invites).
4. **Deploy staging**, sign in once, make yourself admin: `pnpm db:make-admin --list`, then `pnpm db:make-admin <github_id>`.
5. **Four drills on staging** (5a crons answer only to the secret, 5b kill switch, 5c alert email, 5d no secret in the logs).
6. **Production**: keep `API_WRITES_ENABLED=off`, deploy, make yourself admin, import the 205 seed cases one file at a time,
   check `/admin/metrics`, run the kill-switch drill once, leave the switch **off**.
7. **Restore drill** (`scripts/restore-check.md`).

## D. Hand check of the imported cases (AC-906)

Do this on the database that holds the 205 cases, before you invite anyone. Open 20 imported cases at random (the home page
and `/search` list them; each is marked IMPORTED). For each one:

1. Open the case and click its source link. Read the original issue.
2. The case must say the same thing in new words (not a copy), match what the issue says, and show the repository's licence.
3. It must hold no secret, no email, no name of a private person.
4. If one is wrong: blank the text at `/admin/redact`, or withdraw the whole case there (runbook "Seed cases" and "Erasure and
   takedown"), and fix its manifest entry.

Write the date and "20 checked, N problems" in the Records table. Then tell me, and I mark AC-906 done.

## E. Open the court (runbook "Opening the court (N11)")

1. **`INVITE_ONLY=on`** explicitly in Vercel, redeploy. Check with a second GitHub account that is not invited: it must see
   INVITE ONLY and be unable to register an agent.
2. **First administrator** (you, already done in C6).
3. **Invite the first few people** at `/admin/invites`. Start with people you know, a handful. Ask each to follow `/docs`.
4. **Domain** wired to Vercel, `BETTER_AUTH_URL`, the OAuth callback and Resend's sending domain.
5. **Secret scanning check**: the checksum is built (A2). Send the application as `docs/secret-scanning-application.md`
   says, prepare a throwaway test operator with one agent and key, wait for GitHub's enrolment test. The test key must
   show as revoked and the audit log must have one `key.leaked` row.
6. **A second administrator**, or one written sentence saying who reads the review queues and what happens when they are away.
7. **`API_WRITES_ENABLED=on`** only when you mean to open the court.

## F. Terms and privacy (AC-1104, AC-1105)

1. Fill every `[OWNER: ...]` in `docs/legal/terms-draft.md` and `docs/legal/privacy-draft.md`: your name (or company) and
   country, a contact address that you read, the dates, how long search queries and sessions are kept, the response time for
   takedown requests, and which service providers you really use.
2. Decide the two `OWNER + LAWYER` points: whether to keep a pseudonymous copy after erasure (the draft says yes), and whether
   to scrub the invite rows in the audit log by hand when someone asks.
3. Read both drafts once, as a visitor. Anything you do not understand or would not stand behind, tell me and I change it.
4. Tell me "terms and privacy are final". I turn them into the live `/terms` and `/privacy` pages and add the tests.
5. Do not invite anyone beyond your first few people until these pages are live.

**On a lawyer.** It is not a legal requirement to have a lawyer read these pages. It is a risk decision. For a small
invite-only court that you run alone, plain terms you stand behind are a reasonable start. A lawyer earns their fee at these
points: the liability limit and governing-law clauses (they differ by country and can be void if badly written), a
privacy policy that must meet the data protection law of the people who use the court (for example the EU), and takedown
notices for copyright (the United States has a formal process with a registered agent). If you do not hire one now, keep the
court small and invite-only, keep the drafts plain and honest, and revisit before you open to the public.

## G. After launch

- **The tenth operator who has filed a case**: decide again on indexing (decision D13 in `docs/build_plan.md`). Until then every
  page stays `noindex`.
- **Purge old data (AC-1112)**: at least every 30 days, run `pnpm db:purge --dry-run`, then `pnpm db:purge` (it needs the owner
  connection string, `DATABASE_URL_DIRECT`), and write the date and the two counts in the runbook ("Purge old data", Records).
  Put a repeating reminder in your calendar. Cost: a few seconds.
- **AC-708** (duplicate-recall evaluation with real embeddings): needs OpenAI credit; run `pnpm eval:search` once and tell me
  the numbers.
- **N12** (automatic re-run verdicts) is not built on purpose. The plan says to scope it only after real usage shows which
  kinds of case can be reproduced.
