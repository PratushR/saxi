# Saxi

**Effortless accountability, a self-organizing second brain and automatic time tracking.**

[![Watch the film (96 seconds): a night, witnessed](docs/film.jpg)](https://www.saxi.me)

Saxi is a productivity app you talk to. You record a short debrief of your day, and Saxi turns it into tasks, notes,
a timeline and a weekly review. It tracks your time, keeps your notes in order at night, and answers questions about
your own work. It is built for people who lose more time organising than doing.

- **Use it:** [saxi.me](https://www.saxi.me), the hosted service, with a free trial.
- **Run your own:** this repository is the whole app. [docs/self-hosting.md](docs/self-hosting.md) takes about an hour.

## What is in it

| Part | What it does |
|---|---|
| Debrief | Talk for a minute or ten. Saxi writes the tasks, the notes and the day's record from it. |
| Tasks | Type or say a task. Dates, projects and repeats are read from your words. |
| Notes | Write or dictate. At night a librarian titles, files and links what you wrote. |
| Timer | Start and stop by hand, or let Saxi Watcher on your computer track the work for you. |
| Timeline | Your days, weeks and months, each with a line about what happened. |
| Reviews | A weekly and a monthly review built from what you did. |

## How it is built

- **App:** Next.js (App Router), React, Tailwind. Installable on a phone as a web app.
- **Data:** Supabase (Postgres with row-level security, Auth, Storage, Realtime). Every table is private to its owner.
- **AI:** Google Gemini for speech to text, Saxi's voice and the text work. Claude can be named for any text job.
  Every prompt is a versioned file in [prompts/](prompts/), and every model output is validated before it is used.
- **Background work:** one job every 15 minutes, started by the database, does reminders, reviews and the night run.
- **Saxi Watcher:** a single Python file in [desktop/](desktop/) for Windows, Mac and Linux.

Folders: `app/` screens and API routes · `lib/` the logic · `components/` the interface · `prompts/` the prompts ·
`evals/` test cases for the prompts · `supabase/` the database · `tools/` scripts for setup and upkeep · `desktop/` the
watcher.

## Hosted or your own

| | [saxi.me](https://www.saxi.me) | Your own copy |
|---|---|---|
| Setup | None | About an hour; see the guide |
| Cost | A subscription after the trial | Your own Supabase, hosting and AI usage |
| Updates | Automatic | You pull and apply them |
| Saxi Watcher installers | Signed, from saxi.me/watcher and the Microsoft Store | You run the script from `desktop/` |
| Your data | On Saxi's servers in Frankfurt | Wherever you put it |

## How this repository works

Saxi is developed in a private repository. This one receives a copy of every release, as one commit per release. So
the history here is short, and a pull request is not merged with the button: an accepted change is carried into the
private repository and arrives here with the next release, with your name on it. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Copyright © 2026 Pratush Rajpurohit, trading as Rajpurohit Data Consulting.

[AGPL-3.0](LICENSE). You can use, change and share Saxi. If you run a changed copy as a service for other people, you
must offer them your changes under the same licence.

The name "Saxi" and its logo are not part of that licence: see [TRADEMARKS.md](TRADEMARKS.md).

Security problems: please report them privately, as [SECURITY.md](SECURITY.md) describes.
