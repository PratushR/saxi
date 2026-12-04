// Phone-size screenshots of app pages, signed in as the owner (tools/owner-session.ts), to check a UI change
// against the real data. Chrome's profile stays in .tmp/chrome-profile, so --offline can reopen pages from
// the service worker cache: run once online, stop the server, then run with --offline (airplane mode: the
// page's network is cut too, so Supabase is unreachable and navigator.onLine is false).
// Paths go without the leading slash (Git Bash rewrites "/time" into a Windows path). --js="<code>" runs on each
// page before its screenshot, e.g. to open a dialog; --js=@file.js reads the code from a file. The code's
// result (if any) is printed. --mic=<file.wav> gives the page a fake microphone that plays that file. --wait=<ms>: how
// long after opening a page to look (default 4200: past the ~3.6 s opening; a smaller one catches the opening itself).
// Run: npm run build && npx next start, then: npx tsx --env-file=.env tools/ui-shots.ts [--offline] [--dark] [--wide] [--js=…] time capture
// Output: .tmp/shots/<page>.png, plus one line per page: path | highlighted tabs | heading.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownerCookies } from "./owner-session";

const BASE = process.env.APP_URL ?? "http://localhost:3000";
const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const PROBE = `location.pathname + " | active: " + [...document.querySelectorAll("[aria-current=page]")]
  .map((a) => a.textContent).join(", ") + " | h1: " + document.querySelector("h1")?.textContent`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes("--offline");
  const dark = args.includes("--dark");
  const wide = args.includes("--wide");                       // a laptop window instead of a phone
  const jsArg = args.find((a) => a.startsWith("--js="))?.slice(5);
  const js = jsArg?.startsWith("@") ? readFileSync(jsArg.slice(1), "utf8") : jsArg;
  const mic = args.find((a) => a.startsWith("--mic="))?.slice(6);
  const waitArg = args.find((a) => a.startsWith("--wait="))?.slice(7);
  const wait = Number(waitArg ?? 4200);
  const pages = args.filter((a) => !a.startsWith("--")).map((a) => `/${a.replace(/^\/+/, "")}`);
  if (!pages.length) throw new Error("name at least one page, e.g. time capture");
  const cookies = offline ? [] : await ownerCookies();
  mkdirSync(join(".tmp", "shots"), { recursive: true });

  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9337", "--no-first-run",
    `--user-data-dir=${join(process.cwd(), ".tmp", "chrome-profile")}`,
    ...(mic ? ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${mic}`] : []),
    "about:blank"], { stdio: "ignore" });
  try {
    let url = "";
    for (let i = 0; i < 50 && !url; i++) {
      await sleep(200);
      const targets = await fetch("http://127.0.0.1:9337/json/list")
        .then((r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>).catch(() => []);
      url = targets.find((t) => t.type === "page")?.webSocketDebuggerUrl ?? "";
    }
    if (!url) throw new Error(`Chrome didn't start (${CHROME}); set CHROME_PATH`);

    const ws = new WebSocket(url);
    await new Promise((r) => ws.addEventListener("open", r, { once: true }));
    const replies = new Map<number, (result: unknown) => void>();
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(String(m.data)) as { id?: number; result?: unknown };
      if (msg.id) replies.get(msg.id)?.(msg.result);
    });
    let id = 0;
    const send = <T>(method: string, params: object = {}) => new Promise<T>((resolve) => {
      replies.set(++id, resolve as (result: unknown) => void);
      ws.send(JSON.stringify({ id, method, params }));
    });

    await send("Network.enable");
    await send("Runtime.enable");
    if (offline) await send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    for (const c of cookies) await send("Network.setCookie", { ...c, url: BASE, path: "/" });
    await send("Emulation.setDeviceMetricsOverride", wide
      ? { width: 1366, height: 820, deviceScaleFactor: 1, mobile: false }
      : { width: 412, height: 915, deviceScaleFactor: 1, mobile: true });
    await send("Emulation.setFocusEmulationEnabled", { enabled: true });   // headless pages fire no focus events otherwise
    await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });

    for (const page of pages) {
      await send("Page.navigate", { url: BASE + page });
      await sleep(wait);
      if (js) {
        const out = await send<{ result: { value?: unknown } }>("Runtime.evaluate", { expression: js, awaitPromise: true, returnByValue: true });
        if (out.result.value !== undefined) console.log(`js: ${JSON.stringify(out.result.value)}`);
        await sleep(800);
      }
      const probe = await send<{ result: { value: string } }>("Runtime.evaluate", { expression: PROBE, returnByValue: true });
      const shot = await send<{ data: string }>("Page.captureScreenshot", { format: "png" });
      const name = page.slice(1).replace(/[/?&=]/g, "-") + (offline ? "-offline" : "") + (dark ? "-dark" : "") + (wide ? "-wide" : "") + (js ? "-js" : "") + (waitArg ? `-${wait}ms` : "");   // "?" can't be in a Windows file name
      writeFileSync(join(".tmp", "shots", `${name}.png`), Buffer.from(shot.data, "base64"));
      console.log(`${name.padEnd(22)} ${probe.result.value}`);
    }
    ws.close();
  } finally {
    chrome.kill();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
