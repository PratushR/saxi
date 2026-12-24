import { z } from "zod";
import { GET_APP_URL, STORE_APPS } from "@/lib/stores";
import { createAdminClient } from "@/lib/supabase/admin";

const FROM = process.env.MAIL_FROM || "Saxi <hello@mail.saxi.me>";   // MAIL_FROM: a copy run by someone else sends from its own domain
const Sent = z.object({ id: z.string() });

// Resend's allowance is shared with the sign-in codes Supabase sends through it (100 a day on the free plan). Nothing
// counted the app's own emails, so enough accounts sending reviews, deleting themselves or earning referral emails
// could use the day up and leave nobody able to sign in by email (W5). Ordinary emails stop at EMAIL_DAILY_CAP a day
// (UTC); the ones that must go (a withdrawal, a deletion, a money flag, "a computer was linked") have 25 more.
// Raise EMAIL_DAILY_CAP in Vercel when Resend is on its paid plan.
const DAILY_CAP = Number(process.env.EMAIL_DAILY_CAP) || 60;
const MUST_EXTRA = 25;

async function roomToday(must: boolean): Promise<boolean> {
  if (process.env.VITEST) return true;                          // the tests' pretend emails don't use up the day's real ones
  try {
    const { data, error } = await createAdminClient().rpc("take_quota", {
      p_key: "email:all", p_bucket: new Date().toISOString().slice(0, 10), p_amount: 1, p_cap: DAILY_CAP + (must ? MUST_EXTRA : 0),
    });
    if (error) throw error;
    return data === true;
  } catch (e) {
    console.error("email count", e instanceof Error ? e.message : e);   // the counter is down: send rather than lose it
    return true;
  }
}

/**
 * One email through Resend. Throws on failure; callers that must not block (the welcome email) catch it. `headers`:
 * extra mail headers (the tips' List-Unsubscribe). `must`: an email the law or a person's safety needs, sent past the
 * day's ordinary limit.
 */
export async function sendEmail(to: string, subject: string, text: string, headers?: Record<string, string>, must = false): Promise<string> {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY must be set");
  if (!(await roomToday(must))) throw new Error("Today's emails are used up; this one waits for tomorrow");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ from: FROM, to, subject, text, reply_to: "hello@saxi.me", ...(headers && { headers }) }),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${JSON.stringify(json)}`);
  return Sent.parse(json).id;
}

/** `days`: 21 for someone who joined with a friend's code (lib/referrals.ts). */
export function welcomeEmail(name: string, days = 14) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Welcome to Saxi",
    text: `${hi}

You're in. Your ${days}-day trial has started${days > 14 ? ", with 7 extra days from the friend who invited you" : ""}. No card needed.

One thing to try today: open Saxi tonight, tap the mic and talk for a minute about your day. What you did, what slipped, what's next. Saxi turns it into tasks, notes and a record of your day.

${STORE_APPS ? `Saxi in your browser: https://app.saxi.me
Saxi for iPhone and Android: ${GET_APP_URL}
Sign in the same way in both. Another way can start a second, empty account.` : `Open Saxi: https://app.saxi.me
On your phone, add it to your home screen from the browser menu so it opens like an app.`}

If something is confusing or broken, reply to this email. I read every one.

Pratush
Saxi`,
  };
}

/** Sent when a computer is linked to an account (app/api/pc/link). `device` is the computer's own text: only plain characters are kept. */
export function computerLinkedEmail(name: string, device: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  // Letters, digits and a few marks: no dots, slashes or colons, so the name can't read as a link.
  const computer = device.replace(/[^\p{L}\p{N} _'()-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40) || "A computer";
  return {
    subject: "A computer was linked to your Saxi account",
    text: `${hi}

A computer was just linked to your Saxi account: ${computer}

Saxi Watcher on it now sends which program and window are in front, so the Timer can keep track for you.

If that was you, there's nothing to do.

If it wasn't, remove it now: open Saxi → Timer → Automatic tracking and tap the computer to remove it. Then reply to this email and tell me.

Pratush
Saxi`,
  };
}

/** Sent by tools/invite.ts when Pratush lets someone in (invite-only early access, DEPLOY_PLAN 4b). */
export function inviteEmail(name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Your Saxi invite",
    text: `${hi}

Your invite to Saxi is ready. Sign in with this email address, with Google or a 6-digit code:
https://app.saxi.me/login

Your 14 days start when you first sign in. No card needed.

${STORE_APPS ? `On your phone, get the app and sign in there with the same address:
${GET_APP_URL}` : "On your phone, open the link in Chrome or Safari and add it to your home screen, so it opens like an app."}

If something is confusing or broken, reply to this email. I read every one.

Pratush
Saxi`,
  };
}

/**
 * Saxi Watcher is downloadable (CP-93). A tip, not an account message: it goes only to people whose "Tips and offers
 * by email" is on (tools/announce.ts, which adds the last line: why they get it and how to stop).
 */
export function watcherEmail(name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Saxi can now track your time by itself",
    text: `${hi}

Saxi has a new piece for your computer: Saxi Watcher. It notes what you work on, and each stretch of work shows up in Saxi's Timer as a session. No timer to start.

Download it for Windows, Mac or Linux:
https://www.saxi.me/watcher

Three steps:
1. Download it and open it.
2. Your browser opens Saxi. Press "Link this computer".
3. Done. It starts with your computer from now on, and your sessions appear in the Timer once you take a break.

One thing you'll see the first time: your computer asks before opening it.
- Windows says "Windows protected your PC". Choose More info, then Run anyway.
- Mac asks if you're sure you want to open it. Press Open.
The download page has the full steps for each.

What it sees: which program is in front and its window title, and on Windows and Mac a few words read off that window, on your computer itself.

What it never does: record your keystrokes, save or send a picture of your screen, or read the screen of chats, mail, banks and password managers (a list you can edit).

Private browser windows: on Windows nothing is kept from them. On Mac and Linux only Firefox's can be told apart, so pause Saxi before you open one in another browser.

You can pause it or turn it off any time in Saxi: Timer → Automatic tracking.

If you get stuck anywhere, reply to this email and tell me where. I read every one.

Pratush
Saxi`,
  };
}

/** Saxi is in the App Store and on Google Play (docs/STORE_LINKS_PLAN.md). A tip, sent as watcherEmail is. */
export function storesEmail(name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Saxi is now in the App Store and on Google Play",
    text: `${hi}

Saxi now has an app for iPhone and for Android. To get it, open this on your phone:
${GET_APP_URL}

On a computer, that page shows a code to scan with your phone.

Once it's installed:
1. If it asks you to sign in, do it the same way as now: Google, Apple or a code by email. Another way can start a second, empty account.
2. Check that your notes and tasks are there. Then, if Saxi was already on your home screen, delete that old icon. With both, reminders can come twice.
3. If you want reminders, turn them on in the app: More → Settings → Reminders.

If you'd rather stay in your browser, nothing changes there.

If you get stuck anywhere, reply to this email. I read every one.

Pratush
Saxi`,
  };
}

/** The Watcher's link, asked for on the phone (app/api/pc/email-link) and opened on the computer. Asked for, so it isn't a tip. */
export function watcherLinkEmail(name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Your link to Saxi Watcher",
    text: `${hi}

Here's the link you asked for. Open it on your computer (Windows, Mac or Linux):
https://www.saxi.me/watcher

Install Saxi Watcher and open it. Your browser then opens Saxi. Sign in if it asks, the same way as on your phone, and press "Link this computer".

Pratush
Saxi`,
  };
}

/**
 * Three days before the trial ends (lib/trial.ts). `plan`: billing is live, so the email points to Settings → Plan;
 * before that a reply got a payment link by hand.
 */
export function trialEndingEmail(name: string, endsOn: string, india: boolean, plan = false) {
  const hi = name ? `Hi ${name},` : "Hi,";
  const [monthly, yearly] = india ? ["₹293 a month", "₹2,995 a year"] : ["$9 a month", "$72 a year ($6 a month)"];
  const how = plan
    ? `To keep going, choose a plan in Saxi: Settings → Plan
https://app.saxi.me/settings#plan

Monthly: ${monthly}
Yearly: ${yearly}

Paying now doesn't cut your trial short: the first charge is on the day it ends. Cancel any time.`
    : `To keep going, reply to this email with one word:

monthly: ${monthly}
yearly: ${yearly}

I'll send you a payment link.`;
  return {
    subject: `Your Saxi trial ends on ${endsOn}`,
    text: `${hi}

Your Saxi trial ends on ${endsOn}. ${how}

Whatever you decide, everything you've recorded stays yours: Settings → Export downloads all of it.

Pratush
Saxi`,
  };
}

/** The trial's last day (billing live only). */
export function trialLastDayEmail(name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Your Saxi trial ends today",
    text: `${hi}

Today is the last day of your Saxi trial. To keep Saxi's AI reading your recordings and notes, choose a plan:
https://app.saxi.me/settings#plan

If you don't, nothing is lost. Your notes, tasks and timer keep working, and everything stays yours to see and export. Saxi's AI waits until you choose a plan, and then reads what you recorded meanwhile.

Pratush
Saxi`,
  };
}

/** The day after the trial ended without a plan (billing live only). */
export function trialEndedEmail(name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Your Saxi trial has ended",
    text: `${hi}

Your Saxi trial has ended. Everything you made is still there: you can open it, add to it and export it (Settings → Export).

What waits: Saxi's AI. New recordings are saved and read as soon as you choose a plan:
https://app.saxi.me/settings#plan

If Saxi wasn't for you, I'd like to know why. Reply with a line; I read every one.

Pratush
Saxi`,
  };
}

/**
 * A plan was set to end in Dodo's portal (Settings → Plan → Manage billing). The record of the cancellation. `keep`
 * false: it was cancelled at once ("Cancel Now"), so there is nothing to keep; the paid days stay.
 */
export function planCancelledEmail(name: string, endsOn: string, keep = true) {
  const hi = name ? `Hi ${name},` : "Hi,";
  const back = keep ? `Changed your mind? Until ${endsOn}: Settings → Plan → Keep my plan` : "Changed your mind? You can choose a plan again any time: Settings → Plan";
  return {
    subject: "Your Saxi plan is cancelled",
    text: `${hi}

Your Saxi plan is cancelled. Nothing more will be charged, and you keep everything until ${endsOn}.

After that your notes, tasks and timer keep working and everything stays yours to see and export; Saxi's AI stops reading new recordings.

${back}
https://app.saxi.me/settings#plan

Pratush
Saxi`,
  };
}

/**
 * A withdrawal was received and carried out (tools/withdraw.ts → lib/billing/withdraw.ts). The law asks for an
 * acknowledgement with the date and time it was received. `amount` null: nothing had been charged yet. `refunded` false: Dodo didn't take the
 * refund straight away, so it is sent by hand. `inProgress`: a payment that was still with the bank at that moment
 * (Indian cards and UPI take up to 48 h); it is refunded if it goes through.
 */
export function withdrawalEmail(name: string, receivedAt: Date, amount: string | null, refunded: boolean, inProgress: string | null = null) {
  const hi = name ? `Hi ${name},` : "Hi,";
  const when = `${receivedAt.toISOString().slice(0, 10)} at ${receivedAt.toISOString().slice(11, 16)} UTC`;
  const paid = !amount
    ? inProgress ? "" : "Nothing had been charged yet, so there is nothing to refund, and nothing will be charged."
    : refunded
      ? `Your refund of ${amount} is on its way to the way you paid. Banks usually show it within 5 to 10 days.`
      : `Your refund of ${amount} will be sent to the way you paid within 14 days. I'll write when it has gone out.`;
  const waiting = inProgress
    ? `A payment of ${inProgress} was already with your bank when you withdrew. If it goes through, it is refunded in full within 14 days, and I'll write when it has gone out.`
    : "";
  const money = [paid, waiting].filter(Boolean).join("\n\n");
  return {
    subject: "We received your withdrawal from Saxi",
    text: `${hi}

We received your withdrawal from your Saxi plan on ${when}. The plan has ended.

${money}

Everything you made is still yours: you can open it and export it (Settings → Export).

Pratush
Saxi`,
  };
}

/** Before a renewal: 30 days before a yearly one, and before every 6th monthly one. */
export function renewalEmail(name: string, yearly: boolean, renewsOn: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: `Your Saxi plan renews on ${renewsOn}`,
    text: `${hi}

Your Saxi ${yearly ? "yearly" : "monthly"} plan renews on ${renewsOn}${yearly ? "" : ", and every month after that"}, at the same price, until you cancel.

Nothing to do if you'd like to keep going. To cancel or change it: Settings → Plan
https://app.saxi.me/settings#plan

Pratush
Saxi`,
  };
}

/**
 * Days earned by inviting a friend (lib/referrals.ts). `plan`: they pay through Dodo, so the days moved their next
 * payment to `until`; otherwise Saxi now runs until then.
 */
export function referralEmail(name: string, reason: "joined" | "paid", days: number, until: string, plan: boolean) {
  const hi = name ? `Hi ${name},` : "Hi,";
  const what = {
    joined: "A friend you invited has started using Saxi.",
    paid: "A friend you invited has chosen a plan.",
  }[reason];
  return {
    subject: `${days} more days of Saxi, from a friend`,
    text: `${hi}

${what} That adds ${days} days to your Saxi${plan ? `: your next payment moves to ${until}.` : `. It now runs until ${until}.`}

Your invite link and the days it has earned: Settings → Invite
https://app.saxi.me/settings#invite

Pratush
Saxi`,
  };
}

/** The account and everything in it is gone (lib/account.ts). `plan`: a plan was cancelled with it. */
/** `apple`: they hold a plan bought in the iPhone app. Only they can cancel it, in their Apple account. */
export function accountDeletedEmail(name: string, plan: boolean, apple = false) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "Your Saxi account is deleted",
    text: `${hi}

Your Saxi account is deleted, with everything in it: recordings, transcripts, notes, tasks, timer sessions, connections and settings. Backups are cleared within 30 days.
${plan ? "\nYour plan was cancelled with it. Nothing more will be charged.\n" : ""}${apple ? "\nYour plan from the iPhone app is billed by Apple, and deleting the account doesn't cancel it. Cancel it on your iPhone: Settings → your name → Subscriptions → Saxi. Until then Apple keeps charging for it.\n" : ""}
What stays: payment records at Dodo Payments or Apple, which tax law asks them to keep; security logs for up to 180 days; and, for 12 months, a scrambled code of your email address with the date your trial ended, so a new account with the same address doesn't start a second trial. None of them holds recordings or notes.

If you didn't ask for this, reply to this email straight away.

Pratush
Saxi`,
  };
}

/** Free time added by hand (tools/comp.ts). */
export function compEmail(name: string, days: number, until: string, why: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: `${days} more days of Saxi, on me`,
    text: `${hi}

${why ? `${why} ` : ""}I've added ${days} days to your Saxi. It now runs until ${until}, with everything working as before. Nothing to do, and no card needed.

Pratush
Saxi`,
  };
}

// ── Tips (lib/lifecycle.ts): they go only to people with "Tips and offers by email" on, and lifecycle.ts adds the
// footer that says so and how to stop. Copy rules as in the app: describe, never grade.

const sign = "Pratush\nSaxi";

/** One feature a day in the first 7 days, the most useful first; a feature they already use is skipped. */
export function featureEmail(feature: "debrief" | "reminders" | "tasks" | "timer" | "notes" | "watcher" | "timeline", name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  const m = {
    debrief: {
      subject: "Start with one minute, out loud",
      text: `The one habit Saxi is built around: a minute of talking at the end of your day.

Open Saxi, tap the dial and say three things:
- what got done
- what moved
- what's next

Don't tidy it up first. Ramble, jump around, correct yourself. Saxi sorts it into cards, and one tap puts them on your timeline.

Try it tonight:
https://app.saxi.me/capture`,
    },
    reminders: {
      subject: "Let Saxi remind you",
      text: `Saxi can tap you on the shoulder, so you don't have to remember to open it:

- a morning brief, only on days that hold picks, meetings or promises
- an evening nudge, only on days you haven't talked yet
- your week in review, once a week

Two a day at most. Turn them on from your phone: More → Settings → Reminders → On this device.
https://app.saxi.me/settings#reminders

${STORE_APPS ? `On an iPhone, turn them on in the app, not in the browser: ${GET_APP_URL}`
    : "On an iPhone, add Saxi to your home screen first (Share → Add to Home Screen). Reminders work from there."}`,
    },
    tasks: {
      subject: "Say your tasks the way you'd say them",
      text: `In Quest → Tasks there's no form to fill in. Type or say it the way you'd say it to a person:

"Call the bank tomorrow, send Priya the draft on Friday, and book the dentist."

Saxi splits that into three tasks and reads each one's day. Tap the circle when one is done.

A task that keeps moving gets a question, not a red mark: after the third move, Saxi asks whether to break it down or drop it.
https://app.saxi.me/time/tasks`,
    },
    timer: {
      subject: "See where the hours went",
      text: `In Quest → Timer, tap ▶ on one of today's picks when you start, and tap the clock when you stop.

That's all. The session lands in Today, and at the end of the week you can see where your hours went, by project.

No need to be exact. If you forget to stop it, change the end time afterwards.
https://app.saxi.me/time`,
    },
    notes: {
      subject: "Notes that file themselves",
      text: `Hive is where everything that isn't a task goes: an idea, a quote, a list, something you want to find again.

Write it or say it, and leave it there. Don't title it, don't pick a folder. Overnight, Saxi gives each note a title and a topic, and ties it to the notes it belongs with.

The icons at the top switch between an outline, a map and most recent first.
https://app.saxi.me/notes`,
    },
    watcher: {
      subject: "Let your computer keep the timer",
      text: `If you work on a computer, Saxi Watcher can keep track for you. It notes which program and window are in front, and each stretch of work shows up in the Timer as a session. No timer to start.

It never records your keystrokes, never saves or sends a picture of your screen, and doesn't read the screen of chats, mail, banks or password managers. On Windows it keeps nothing from private browser windows; on Mac and Linux, only Firefox's are skipped. You can pause it any time.

Download it for Windows, Mac or Linux:
https://www.saxi.me/watcher`,
    },
    timeline: {
      subject: "Pinch your Timeline",
      text: `Everything you've said, done and timed is on one line, in order. Open Saxi → Timeline and pinch it.

Fingers apart go into the day under them. Fingers together step out to the week, the month and the year. On a laptop: Ctrl + scroll.
https://app.saxi.me/timeline

One more thing: friends get 21 days free with your link, and you get 7 days when one starts. It's in Settings → Invite.`,
    },
  }[feature];
  return { subject: m.subject, text: `${hi}\n\n${m.text}\n\n${sign}` };
}

/** The morning after a weekly review nobody opened: the week in numbers and the way in. `range`: "Monday 16 November to Sunday 22 November". `picks`: how many it suggests. */
export function weekEmail(name: string, range: string, headline: string, counts: { wins: number; moved: number; decisions: number; ideas: number }, picks: number) {
  const hi = name ? `Hi ${name},` : "Hi,";
  const n = (k: number, one: string, many = `${one}s`) => (k ? `${k} ${k === 1 ? one : many}` : null);
  const more = [n(counts.wins, "win"), counts.moved ? `${counts.moved} moved` : null, n(counts.decisions, "decision"), n(counts.ideas, "idea")].filter(Boolean).join(" · ");
  return {
    subject: `Your week: ${headline}`,
    text: `${hi}

Your week, ${range}:
${headline}${more ? `\n${more}` : ""}

The full review is ready${picks ? `, with ${n(picks, "suggested pick")} for the week ahead` : ""}:
https://app.saxi.me/review/week

${sign}`,
  };
}

/** Once, after 7 days without a word, a note or a session. */
export function quietEmail(name: string) {
  const hi = name ? `Hi ${name},` : "Hi,";
  return {
    subject: "No backlog. Just the 3 biggest things.",
    text: `${hi}

It's been a while since Saxi heard from you. That's fine: nothing has piled up, and there's nothing to catch up on.

When you're ready, open Saxi, tap the dial and say the 3 biggest things since last time. A minute is enough.
https://app.saxi.me/capture

And if Saxi isn't working for you, I'd like to know why. Reply with a line; I read every one.

${sign}`,
  };
}
