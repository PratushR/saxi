# Contributing to Saxi

Thank you for wanting to help. Three things are different here from most projects; please read them first.

## 1. This repository is a copy

Saxi is developed in a private repository, and this one gets a copy of each release. So:

- **Issues** are welcome here: bugs, ideas, questions about running your own copy.
- **Pull requests** are welcome too, but they are not merged with the button. An accepted change is carried into the
  private repository by hand and arrives here with the next release, with you named as its author. The pull request
  is then closed with a link to that release.
- Small, focused pull requests are much easier to carry over than large ones. For anything big, open an issue first.

## 2. The contributor agreement

Before a change of yours can go in, you agree to the [contributor agreement](CLA.md). In short: you keep the copyright
in your work, and you give Saxi's owner the right to use it under any licence. That is what lets Saxi stay AGPL here
while its owner also runs the hosted service. A bot asks you to agree, once, with a comment on your first pull request.

## 3. The name

Changes to the code are free under the AGPL. The name and logo are not: see [TRADEMARKS.md](TRADEMARKS.md).

## Setting up

You need Node 24 or newer, and a Supabase project with an AI key if you want to run the app, not only its tests.
[docs/self-hosting.md](docs/self-hosting.md) has the full steps.

```bash
npm ci
npm run lint
npm run typecheck
npx vitest run --exclude "supabase/tests/**"     # the unit tests: no database, no keys
```

- `supabase/tests/` are database tests. They sign in to the project in your `.env` and make throwaway accounts there,
  so run them against a database of your own, never one with real people in it: `npx vitest run supabase/tests`.
  CI runs them on a local Supabase, and so can you if you have Docker: `supabase start` builds one from
  `supabase/migrations`, and `supabase status -o env` prints its address and keys for `.env`
  (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`; add `ALLOWED_EMAIL`,
  `SITE_URL` and a `CRON_SECRET`). The exact steps are the `database` job in `.github/workflows/ci.yml`.
- `npm run evals`, `npm run evals:answers` and `npm run evals:tasks` run the prompts against the cases in `evals/`.
  They call the AI with your own key (cents per run).

## House rules for code

- All date logic lives in `lib/time.ts` (each person's own time zone, with the day ending at 04:00). No date maths in
  components.
- AI services and other outside APIs are called from server code only. No key ever reaches the browser.
- Every model output and every outside payload is validated with Zod before it is used.
- Prompts are versioned files in `prompts/`. A changed prompt is a new version (`name.v2.md`), and its eval runs before
  the code points at it. A prompt that works on one model can misbehave on another: run the eval for the model too.
- Anything outside Saxi that is down shows a banner and never blocks recording.
- Words on screen never say "overdue", "failed", "missed" or "streak". Say "needs a decision", "moved", "not yet",
  "didn't go through".
- No personal data in tests, fixtures or evals: made-up names and addresses at `example.com` only.

## Reporting a security problem

Privately, please: [SECURITY.md](SECURITY.md).
