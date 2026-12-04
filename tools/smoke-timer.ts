// End to end through the real Time routes, signed in as the owner: start → stop → describe → Gemini title,
// summary and project → delete. Needs the app running (npm run build && npx next start, or APP_URL).
// It touches live data, so it aborts if a timer is already running and deletes only the session it made.
// One Gemini call per run (fractions of a cent).
// Run: npx tsx --env-file=.env tools/smoke-timer.ts ["what you worked on"]
import { ownerCookies } from "./owner-session";

const BASE = process.env.APP_URL ?? "http://localhost:3000";

async function main() {
  const cookie = (await ownerCookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const api = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(BASE + path, { ...init, headers: { cookie, "content-type": "application/json" } });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${res.status} ${json.error ?? ""}`);
    return json;
  };

  const before = await api(`/api/time/sessions?from=${encodeURIComponent(new Date().toISOString())}`);
  if (before.running) throw new Error("A timer is running. Stop it first: this check never touches a real session.");
  const names = new Map<string, string>(before.projects.map((p: { id: string; name: string }) => [p.id, p.name]));

  const started = await api("/api/time/start", { method: "POST" });
  if (started.already) throw new Error("start returned an existing session; aborting");
  const id: string = started.running.id;
  try {
    const again = await api("/api/time/start", { method: "POST" });
    console.log(`second start returns the same session: ${again.running.id === id && again.already ? "yes" : "NO"}`);
    await new Promise((r) => setTimeout(r, 1500));
    const { session: stopped } = await api("/api/time/stop", { method: "POST" });
    console.log(`stopped after ${((Date.parse(stopped.ended_at) - Date.parse(stopped.started_at)) / 1000).toFixed(1)} s`);

    const description = process.argv[2]
      ?? "Worked on the Sakshi app: moved the time tracker's timer into the unified app and wrote its tests.";
    const t0 = Date.now();
    const { session: s, warning } = await api(`/api/time/sessions/${id}`, {
      method: "PATCH", body: JSON.stringify({ description, focus_level: 7, effective_seconds: 999_999 }),
    });
    console.log(`summary in ${Date.now() - t0} ms${warning ? ` · didn't go through: ${warning}` : ""}`);
    console.log(`  title:      ${s.title}`);
    console.log(`  summary:    ${s.summary}`);
    console.log(`  project:    ${s.project_id ? names.get(s.project_id) ?? s.project_id : "(none)"}`);
    console.log(`  suggestion: ${s.project_suggestion ?? "(none)"}`);
    console.log(`  effective clamped to the session: ${s.effective_seconds <= 3 ? "yes" : `NO (${s.effective_seconds})`}`);
    if (warning || s.ai_status !== "ok") process.exitCode = 1;
  } finally {
    await api(`/api/time/sessions/${id}`, { method: "DELETE" });
    console.log("test session deleted");
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
