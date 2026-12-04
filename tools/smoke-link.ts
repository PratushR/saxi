// End-to-end check of linking a computer, against the running app and the real watcher script.
// Uses a scratch SAXI_HOME, never ~/.saxi; the link it makes for the owner is removed at the end.
// Run: npx tsx --env-file=.env tools/smoke-link.ts   (APP_URL=https://app.saxi.me for the live app; default http://localhost:3000)
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownerCookies } from "./owner-session";

const URL_ = (process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`); if (!ok) failed++; };

async function main() {
  const home = mkdtempSync(join(tmpdir(), "saxi-link-"));
  const cookie = (await ownerCookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  const authed = (path: string, init: RequestInit = {}) => fetch(URL_ + path, { ...init, redirect: "manual", headers: { ...init.headers, cookie, "content-type": "application/json" } });

  // 1. the watcher asks for a link (its browser is replaced by an echo)
  const env = { ...process.env, SAXI_HOME: home, SAXI_URL: URL_, SAXI_NO_DIALOGS: "1", BROWSER: "cmd.exe /c echo %s", SAXI_TOKEN: "" };
  const watcher = spawn("python", ["desktop/saxi-watcher.py", "link"], { env });
  let out = "";
  watcher.stdout.on("data", (d) => { out += d; });
  watcher.stderr.on("data", (d) => { out += d; });
  const done = new Promise<number | null>((r) => watcher.on("exit", r));
  for (let i = 0; i < 40 && !/code=([A-Z0-9]{8})/.test(out); i++) await new Promise((r) => setTimeout(r, 500));
  const code = out.match(/code=([A-Z0-9]{8})/)?.[1] ?? "";
  check("the watcher got a code", code.length === 8, out.trim().slice(0, 120));

  // 2. the page: signed out keeps the code; signed in shows the computer; a made-up code doesn't
  const out1 = await fetch(`${URL_}/link?code=${code}`, { redirect: "manual" });
  check("signed out: to /login, the code kept in a cookie", out1.status === 307 && (out1.headers.get("set-cookie") ?? "").includes(`link=${code}`), `${out1.status} ${out1.headers.get("location")}`);
  const back = await fetch(`${URL_}/time`, { redirect: "manual", headers: { cookie: `${cookie}; link=${code}` } });
  check("after sign-in: back to /link with the code", back.status === 307 && (back.headers.get("location") ?? "").endsWith(`/link?code=${code}`), `${back.status} ${back.headers.get("location")}`);
  const page = await (await authed(`/link?code=${code}`)).text();
  check("the page asks about this computer", page.includes("Link this computer?") && page.includes("Windows"));
  const none = await (await authed(`/link?code=ZZZZZZZZ`)).text();
  check("a made-up code isn't waiting", none.includes("waiting any more"));

  // 3. not linked until yes; a stranger can't say yes; the owner can
  const before = await authed("/api/pc/link");
  const n0 = ((await before.json()).computers as unknown[]).length;
  check("PUT without sign-in is refused", (await fetch(`${URL_}/api/pc/link`, { method: "PUT", body: JSON.stringify({ code }) })).status === 401);
  check("PUT with a wrong code is 404", (await authed("/api/pc/link", { method: "PUT", body: JSON.stringify({ code: "ZZZZZZZZ" }) })).status === 404);
  const yes = await authed("/api/pc/link", { method: "PUT", body: JSON.stringify({ code: code.toLowerCase() }) });
  check("the owner says yes", yes.status === 200, JSON.stringify(await yes.json()));
  check("the same code can't be used twice", (await authed("/api/pc/link", { method: "PUT", body: JSON.stringify({ code }) })).status === 404);

  // 4. the watcher notices within a few seconds and keeps its token
  const exit = await Promise.race([done, new Promise<string>((r) => setTimeout(() => r("timeout"), 20000))]);
  const envFile = join(home, ".env");
  check("the watcher linked and saved its token", exit === 0 && existsSync(envFile), `exit ${exit}`);
  const token = existsSync(envFile) ? readFileSync(envFile, "utf8").match(/SAXI_TOKEN=(\S+)/)?.[1] ?? "" : "";
  const act = await fetch(`${URL_}/api/activity`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ device: "link-check", events: [] }) });
  check("its token sends activity", act.status === 200, JSON.stringify(await act.json()));
  const list = (await (await authed("/api/pc/link")).json()).computers as { id: string; device: string; os: string }[];
  check("the app lists the computer", list.length === n0 + 1 && list.some((c) => c.os === "windows"), JSON.stringify(list.map((c) => c.device)));

  // 5. the watcher's goodbye removes it; then it's unknown; the owner's own PC token still works
  const bye = await fetch(`${URL_}/api/pc/link`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } });
  check("the watcher unlinks itself", bye.status === 200);
  const after = await fetch(`${URL_}/api/activity`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ device: "link-check", events: [] }) });
  check("then Saxi doesn't know it", after.status === 401);
  check("nothing left in the list", ((await (await authed("/api/pc/link")).json()).computers as unknown[]).length === n0);
  check("DELETE without sign-in or token is refused", (await fetch(`${URL_}/api/pc/link?id=00000000-0000-4000-8000-000000000000`, { method: "DELETE" })).status === 401);
  check("a bad request for a code is 400", (await fetch(`${URL_}/api/pc/link`, { method: "POST", body: JSON.stringify({ token_hash: "x", device: "d", os: "windows" }) })).status === 400);
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
