import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { kickNight, workNightQueue } from "@/lib/night/run";

export const maxDuration = 300;

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * Night runs for every user (W2, lib/night/run.ts). Started by the tick when runs are queued, with the same
 * `Authorization: Bearer <CRON_SECRET>`; answers 202 at once and works the queue in the background. Rows left when
 * the time is nearly up start another call of this route.
 */
export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get("authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "";
  if (!secret || !timingSafeEqual(digest(given), digest(secret))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const origin = new URL(request.url).origin;
  const deadline = Date.now() + (maxDuration - 20) * 1000;
  after(async () => {
    try {
      const { more } = await workNightQueue(deadline);
      if (more) await kickNight(origin);
    } catch (e) {
      console.error("night:", e);
    }
  });
  return Response.json({ ok: true }, { status: 202 });
}
