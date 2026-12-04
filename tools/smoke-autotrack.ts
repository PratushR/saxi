// End to end for automatic tracking, through the real routes: a made-up 80-minute stretch of PC activity goes in
// through /api/activity with the PC token (as desktop/saxi-watcher.py sends it), Saxi files it into auto sessions
// (Gemini names and files them), then one of his own sessions added over the first one trims it, and everything the
// check made is deleted. It touches live data, so it uses 04:20-05:40 this morning and aborts if anything is there,
// or if activity was already filed past it. One or two Gemini calls. Needs the app running (npm run build && npx
// next start, or APP_URL).
// Run: npx tsx --env-file=.env tools/smoke-autotrack.ts
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createAdminClient, getOwnerId } from "@/lib/supabase/admin";
import { dayStart, localDay, timeOfDay } from "@/lib/time";
import { ownerCookies } from "./owner-session";

const BASE = process.env.APP_URL ?? "http://localhost:3000";
const env = (file: string) => Object.fromEntries(readFileSync(file, "utf8").split(/\r?\n/).map((l) => /^([A-Z_]+)=(.*)$/.exec(l)).filter(Boolean).map((m) => [m![1], m![2].trim()]));

async function main() {
  const token = process.env.SAXI_TOKEN ?? env(join(homedir(), ".voice-dictation", ".env")).SAKSHI_TOKEN;
  if (!token) throw new Error("No PC token: run tools/link-pc.ts first");
  const db = createAdminClient();
  const userId = await getOwnerId(db);

  const t0 = dayStart(localDay()).getTime() + 20 * 60_000;        // 04:20 today
  const at = (min: number) => new Date(t0 + min * 60_000).toISOString();
  const [from, to] = [at(0), at(80)];
  if (Date.parse(to) > Date.now() - 10 * 60_000) throw new Error("Too early in the day: 05:40 hasn't settled yet");

  const [mine, seen, settings] = await Promise.all([
    db.from("time_sessions").select("id").eq("user_id", userId).lt("started_at", to).or(`ended_at.is.null,ended_at.gt."${from}"`),
    db.from("activity").select("id").eq("user_id", userId).lt("started_at", to).gt("ended_at", from),
    db.from("settings").select("activity_filed_until").eq("user_id", userId).single(),
  ]);
  if (mine.data?.length || seen.data?.length) throw new Error("Something is already logged 04:20-05:40 today; this check won't touch it");
  const filedBefore = settings.data?.activity_filed_until as string | null;
  if (filedBefore && Date.parse(filedBefore) > Date.parse(from)) throw new Error(`Activity is filed up to ${filedBefore}; this check needs an earlier stretch`);

  const w = (a: number, b: number, app: string, title: string) => ({ id: crypto.randomUUID(), app, title, started_at: at(a), ended_at: at(b) });
  const events = [
    w(0, 21, "Code.exe", "activity.ts - sakshi app - Visual Studio Code"),
    w(21, 22, "chrome.exe", "WhatsApp - Google Chrome"),
    w(22, 35, "Code.exe", "file.ts - sakshi app - Visual Studio Code"),
    w(35, 45, "Code.exe", "timer-screen.tsx - sakshi app - Visual Studio Code"),
    w(45, 68, "chrome.exe", "Northwind lead list cleanup - Google Sheets - Google Chrome"),
    w(68, 80, "chrome.exe", "Lo-fi beats to focus to - YouTube - Google Chrome"),
  ];
  const sessionIds: string[] = [];
  let mineId: string | null = null;
  const cookie = (await ownerCookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  try {
    const res = await fetch(`${BASE}/api/activity`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ device: "smoke-test", events }),
    });
    const answer = await res.json();
    if (!res.ok) throw new Error(`POST /api/activity: ${res.status} ${answer.error ?? ""}`);
    console.log(`uploaded: stored ${answer.stored} of ${events.length} windows; paused_until ${answer.paused_until}`);

    const started = Date.now();
    let filed: { id: string; started_at: string; ended_at: string; title: string; summary: string; project_id: string | null; project_suggestion: string | null; ai_status: string }[] = [];
    while (Date.now() - started < 90_000) {
      const { data } = await db.from("time_sessions").select("id, started_at, ended_at, title, summary, project_id, project_suggestion, ai_status")
        .eq("user_id", userId).eq("auto", true).gte("started_at", from).lte("ended_at", to).order("started_at");
      filed = data ?? [];
      if (filed.length) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    sessionIds.push(...filed.map((s) => s.id));
    if (!filed.length) throw new Error("Nothing was filed within 90 s");
    console.log(`filed in ${((Date.now() - started) / 1000).toFixed(1)} s:`);
    const { data: projects } = await db.from("projects").select("id, name").eq("user_id", userId);
    const names = new Map((projects ?? []).map((p) => [p.id, p.name]));
    for (const s of filed) {
      console.log(`  ${timeOfDay(s.started_at)} – ${timeOfDay(s.ended_at)}  ${s.title}  [${s.project_id ? names.get(s.project_id) : s.project_suggestion ? `new? ${s.project_suggestion}` : "no project"}] ${s.ai_status}`);
      console.log(`      ${s.summary}`);
    }
    const same = (a: string, b: string) => Date.parse(a) === Date.parse(b);
    const tiles = filed.every((s, i) => i === 0 || same(s.started_at, filed[i - 1].ended_at));
    const whole = tiles && same(filed[0].started_at, from) && same(filed.at(-1)!.ended_at, to);
    console.log(`sessions tile the stretch: ${whole ? "yes" : "NO"}`);

    // His own session over the start of the first one: the auto session makes room (it now starts where his ends).
    const own = await fetch(`${BASE}/api/time/sessions`, {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ started_at: at(0), ended_at: at(10) }),
    });
    const ownJson = await own.json();
    if (!own.ok) throw new Error(`POST /api/time/sessions: ${own.status} ${ownJson.error ?? ""}`);
    mineId = ownJson.session.id;
    const { data: after } = await db.from("time_sessions").select("id, started_at, ended_at").in("id", sessionIds);
    const first = after?.find((s) => s.id === filed[0].id);
    const trimmed = first && same(first.started_at, at(10));
    console.log(`his session 04:20-04:30 trimmed the first auto session to ${first ? `${timeOfDay(first.started_at)} – ${timeOfDay(first.ended_at)}` : "(gone)"}: ${trimmed ? "yes" : "NO"}`);
    if (!whole || !trimmed) process.exitCode = 1;
  } finally {
    if (mineId) await db.from("time_sessions").delete().eq("id", mineId);
    if (sessionIds.length) await db.from("time_sessions").delete().in("id", sessionIds);
    await db.from("activity").delete().in("id", events.map((e) => e.id));
    await db.from("settings").update({ activity_filed_until: filedBefore }).eq("user_id", userId);
    console.log("test activity and sessions deleted; filing mark put back");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
