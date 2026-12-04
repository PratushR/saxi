import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { z } from "zod";
import { kickNight, nightsWaiting } from "@/lib/night/run";
import { PART, runTick, tickOnce, tickPeople } from "@/lib/tick/run";

export const maxDuration = 300;   // the jobs run in after(); a slow feed or a recording being retried can take a while

const digest = (s: string) => createHash("sha256").update(s).digest();
const Part = z.object({
  users: z.array(z.uuid()).min(1).max(PART), part: z.number().int().min(1), parts: z.number().int().min(1), now: z.iso.datetime(),
});

/**
 * pg_cron's call every 15 minutes (migration 20261013120000), with `Authorization: Bearer <CRON_SECRET>` read from
 * Supabase Vault. Answers 202 at once, so pg_net's timeout never cuts a job short; the jobs log to job_runs.
 *
 * That call hands people out in parts of PART and starts one call of this same route per part (`?part=n`, the people
 * in the body), so no call has to fit everyone inside 300 s. A part that didn't start is done here instead. Then, not
 * waiting for the parts: the night route if runs are waiting, and the once-a-tick work (referral rewards).
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
  if (!secret || !timingSafeEqual(digest(given), digest(secret))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const url = new URL(request.url);
  const deadline = Date.now() + (maxDuration - 20) * 1000;

  if (url.searchParams.has("part")) {                         // one part: never hands out again, whatever the body says
    const body = Part.safeParse(await request.json().catch(() => null));
    if (!body.success) return Response.json({ error: "Bad part" }, { status: 400 });
    const { now, ...part } = body.data;
    after(async () => {
      try {
        const { queued } = await runTick(new Date(now), undefined, { ...part, deadline });
        if (queued) await kickNight(url.origin);              // nights this part just queued start now, not next tick
      } catch (e) {
        console.error(`tick part ${part.part}:`, e);
      }
    });
    return Response.json({ ok: true }, { status: 202 });
  }

  after(async () => {
    try {
      const now = new Date();
      const groups = await tickPeople();
      // ponytail: every part starts at once; past ~10,000 people (200 calls), start them a few at a time.
      await Promise.all(groups.map(async (users, i) => {
        const part = { users, part: i + 1, parts: groups.length };
        const res = await fetch(`${url.origin}/api/cron/tick?part=${part.part}`, {
          method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
          body: JSON.stringify({ ...part, now: now.toISOString() }),
        }).catch(() => null);
        if (res?.status === 202) return;
        console.error(`tick: part ${part.part} didn't start (${res?.status ?? "no answer"}), running it here`);
        await runTick(now, undefined, { ...part, deadline }).catch((e) => console.error(`tick part ${part.part}:`, e));
      }));
      if (await nightsWaiting()) await kickNight(url.origin);   // night runs (W2) go on in their own call
      await tickOnce(now, undefined, deadline);
    } catch (e) {
      console.error("tick:", e);
    }
  });
  return Response.json({ ok: true }, { status: 202 });
}
