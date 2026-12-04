# Running your own copy of Saxi

About an hour, most of it making accounts. At the end Saxi runs on your computer or your own address, for you alone,
with your own database and your own AI key. Nothing reaches app.saxi.me.

Steps 1 to 6 were run as written on 2026-12-04, on a new Supabase project on the free plan and a computer running the
app (`next dev`): sign-in, the first screens, every main page, a typed task read by the AI, and the 15-minute job.
The same day steps 1 to 5, 7 and 9 were run from this repository's code against a copy hosted on Vercel (deployed with
Vercel's command line): the first screens and every main page, a voice recording through to its review screen, turning
reminders on and "Send a test" in a desktop Chrome, the 15-minute job calling the hosted address, and the watcher file
linking to the copy and sending to it.
Not tried: a phone (the home-screen app, a reminder arriving on it), a host other than Vercel, and the watcher left
running for days against a copy.

## What you need

| Thing | Why | Cost |
|---|---|---|
| Node 24 or newer | runs the app and the setup tools | free |
| A [Supabase](https://supabase.com) project | the database, sign-in, file storage | the free plan is enough for one person |
| The [Supabase CLI](https://supabase.com/docs/guides/cli) | applies the database files | free |
| A [Gemini API key](https://aistudio.google.com) | speech to text, Saxi's voice, the text work | pay as you go; cents a day for one person |
| Somewhere to run it | your computer to try it; a host such as Vercel to use it from your phone | free tiers exist |

## 1. Make the Supabase project

Create a project, in a region near you. Then collect four things from its dashboard:

1. The project's address: `https://<project>.supabase.co`.
2. The publishable key and the secret key (Settings → API Keys).
3. The **Session pooler** connection line (the Connect button), with your database password filled in.
4. An access token for the setup tools (your account menu → Access Tokens).

## 2. Get the code and fill in `.env`

```bash
git clone https://github.com/PratushR/saxi.git
cd saxi
npm ci
cp .env.example .env
```

Open `.env` and fill in the blocks "Needed" and "Setup tools only". Three of them need a word:

- `ALLOWED_EMAIL`: your own address. With no mailer of your own (step 8), use the address of your Supabase account:
  Supabase's built-in mailer only writes to the project's own team.
- `SITE_URL`: where this copy will live. `http://localhost:3000` while you try it.
- `CRON_SECRET` and `TOKEN_ENCRYPTION_KEY`: make them with

  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"      # CRON_SECRET
  node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # TOKEN_ENCRYPTION_KEY
  ```

Leave the block "Saxi's hosted service" empty. With `BILLING_MODE` empty nothing asks for payment and nothing is
capped by a trial.

## 3. Build the database

```bash
npx tsx --env-file=.env tools/db.ts db push
```

This runs every file in `supabase/migrations/` in order and records which ones ran, so the same command later applies
only what is new. It makes the tables (each row readable only by its owner), the storage bucket for recordings, and a
job inside the database that runs every 15 minutes. That job does nothing until step 5 tells it where your copy is.

## 4. Set up sign-in

```bash
npx tsx --env-file=.env tools/auth-config.ts --apply
```

It sets where a sign-in may send you back to (`SITE_URL`), turns on the token hook the app relies on, and keeps
sign-up closed: only accounts you make can sign in. It prints the settings it left behind.

## 5. Make your account

```bash
npx tsx --env-file=.env tools/seed.ts            # add --demo for a few made-up projects
```

It makes the account for `ALLOWED_EMAIL`, marks it as the owner, and stores `CRON_SECRET` and `SITE_URL` in the
database's vault, so the 15-minute job calls your copy with your secret.

## 6. Start it and sign in

```bash
npm run build
npx next start            # or: npm run dev
```

Open `SITE_URL` in a browser.

1. Enter your email and choose **Continue with email**.
2. Supabase sends an email with a sign-in link. Open the link **in the same browser**. (The page also offers a box for
   a 6-digit code: that is for copies with their own mailer, step 8. The Google and Apple buttons do nothing until you
   set them up.)
3. The first screen, "Before we start", is written for the hosted service. On your own copy it is the switch that
   lets the AI read what you record: your yes is stored in your own database, and you can take it back in Settings →
   Privacy.
4. Give your name and time zone, then record a first debrief or type a task.

## 7. Host it, so your phone can use it

Saxi is a Next.js app. The hosted service runs on Vercel; any host that runs `next start` should work, as long as a
request may run for up to 5 minutes (the 15-minute job and the night run do their work after answering).

1. Deploy the code with the same values as your `.env`, except the block "Setup tools only".
2. Change `SITE_URL` in your `.env` to the deployed address, and run steps 4 and 5 again. They update where sign-in
   returns to and where the 15-minute job calls.
3. On your phone, open the address and add it to the home screen.
   On an iPhone, set up codes by email first (step 8): the installed app can't use the emailed link, which opens in
   Safari instead.

For reminders on the phone, make a key pair with `npx web-push generate-vapid-keys`, fill in the three `VAPID` lines,
and deploy again. `VAPID_SUBJECT` is your deployed `SITE_URL` and must start with `https://` (or be
`mailto:you@example.com`): with `http://localhost:3000` in it, turning reminders on works but nothing is ever sent.

On Vercel, `vercel.json` runs the app's functions in Frankfurt (`fra1`). Change it to the region nearest your database.

## 8. Optional

- **Codes by email instead of a link.** Make a [Resend](https://resend.com) account, set `RESEND_API_KEY` and
  `MAIL_FROM` (an address Resend lets you send from), and run step 4 again. Sign-in emails then carry a 6-digit code
  and can go to any address.
- **Continue with Google.** Make an OAuth client in Google Cloud whose redirect address is
  `https://<project>.supabase.co/auth/v1/callback`, set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, and run step 4
  again.
- **Claude for the text work.** Set `ANTHROPIC_API_KEY` and name a `claude-*` model in `DEBRIEF_MODEL` (the hosted
  service uses `claude-sonnet-5-5` there). Speech to text and Saxi's voice stay on Gemini.
- **More people.** Run step 4 with `--open` to let anyone sign up.
  Read [TRADEMARKS.md](../TRADEMARKS.md) first: a copy offered to other people needs its own name, and the AGPL asks you to offer them your source (`NEXT_PUBLIC_SOURCE_URL`).

## 9. Automatic time tracking

Saxi Watcher is one Python file. The installers on saxi.me talk only to app.saxi.me, so with your own copy you run the
file itself, on the computer you work on:

```bash
SAXI_URL=https://your-copy.example python3 desktop/saxi-watcher.py install
```

It opens your copy's link page; say yes there while signed in. `python3 desktop/saxi-watcher.py status` shows what it
sees and whether your copy answers.

## Updating

```bash
git pull
npm ci
npx tsx --env-file=.env tools/db.ts db push      # only the new database files run
```

Then build and deploy again. Each release here is one commit; its message carries the version shown in Settings.

## What is different from app.saxi.me

- No billing, no trial, no referral rewards and no tips by email, unless you switch them on.
- The Terms and Privacy links, and the support address in a few messages, still point at saxi.me. They describe the
  hosted service, not your copy.
- The uptime check in the database is empty. To have it watch your copy, add a row to `uptime_watch` and put
  `resend_api_key` and `uptime_alert_to` in the vault.
- You are the one who updates it and keeps the backups.

## If something doesn't work

- **The page keeps returning to "Before we start".** The token hook is off. Run step 4 again and sign in again.
- **No sign-in email.** Without a mailer of your own, Supabase sends 2 emails an hour and only to the project's team.
  Check that `ALLOWED_EMAIL` is your Supabase account's address, or set up step 8.
- **"New accounts are closed here for now."** The address you typed has no account. Step 5 makes the one for
  `ALLOWED_EMAIL`.
- **Reminders, reviews and the night run never happen.** The 15-minute job has no address. Run step 5 again, and
  check Settings → System: it says when the job last ran.
- **The AI doesn't answer.** Check `GEMINI_API_KEY` and the three model names in the "Needed" block.
- **"Send a test" says it didn't go through.** `VAPID_SUBJECT` where the app runs isn't an `https://` address or a
  `mailto:` one (step 7). Your host's log has the line: "Vapid subject is not an https: or mailto: URL".

Questions and problems: open an issue.
