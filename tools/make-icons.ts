// Renders Sakshi's app icons from components/mark/geometry.ts with headless Chrome:
// public/icons/icon-192.png, icon-512.png, icon-maskable-512.png, apple-touch-icon.png and app/icon.png (favicon), and
// badge-96.png: the line mark in white on transparent, which Android shows in the status bar for a reminder (it reads
// only the alpha channel).
// usage: npx tsx tools/make-icons.ts             writes the icons
//        npx tsx tools/make-icons.ts --preview   a sheet of every mark, both themes → .tmp/icons/preview.png
//        npx tsx tools/make-icons.ts --ios       the iPhone app's icon and launch image only (mobile/ios)
//        npx tsx tools/make-icons.ts --android   the Android app's icons and launch image only (android/)
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { markInner, yantraPetals, type MarkKind } from "../components/mark/geometry";

const CHROME = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
const CSS = readFileSync("components/mark/mark.css", "utf8");
const BG = "#0f0a1e";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Maskable: Android crops to its own shape, keeping at least the centre circle of 80% (W3C safe zone), so the mark
// stays inside it. The others get a rounded tile of their own (iOS rounds the Apple one itself).
const ICONS = [
  { file: "public/icons/icon-192.png", px: 192, radius: 0.22, scale: 0.9 },
  { file: "public/icons/icon-512.png", px: 512, radius: 0.22, scale: 0.9 },
  { file: "public/icons/icon-maskable-512.png", px: 512, radius: 0, scale: 0.82 },
  { file: "public/icons/apple-touch-icon.png", px: 180, radius: 0, scale: 0.86 },
  { file: "app/icon.png", px: 48, radius: 0.22, scale: 0.96 },
];

// The iPhone app (mobile/): iOS rounds the icon itself and refuses one with an alpha channel; the launch image is the
// mark, small, on the app's background (the storyboard fills the screen with it, cropping the sides).
const IOS_ASSETS = "mobile/ios/App/App/Assets.xcassets";
const IOS_ICONS = [
  { file: `${IOS_ASSETS}/AppIcon.appiconset/AppIcon-512@2x.png`, px: 1024, radius: 0, scale: 0.86 },
  ...["", "-1", "-2"].map((n) => ({ file: `${IOS_ASSETS}/Splash.imageset/splash-2732x2732${n}.png`, px: 2732, radius: 0, scale: 0.12 })),
];

// The Android app (android/). The launcher icon at each screen density, for phones before Android 8. For later ones
// the mark alone, which the phone cuts to its own shape: the same size on the icon as the installed web app's (its
// maskable icon is drawn at 91 of the layer's 108 units). The line mark in white is the tinted icon (Android 13) and
// the status-bar icon of a reminder. The launch image is 300 units wide at the densest screen, the mark small in it.
const RES = "android/app/src/main/res";
const ANDROID_ICONS: { file: string; px: number; radius: number; scale: number; bg?: string; line?: boolean }[] = [
  ...Object.entries({ mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }).map(([d, px]) => ({ file: `${RES}/mipmap-${d}/ic_launcher.png`, px, radius: 0.22, scale: 0.9 })),
  { file: `${RES}/drawable-xxxhdpi/ic_launcher_foreground.png`, px: 432, radius: 0, scale: 0.69, bg: "transparent" },
  { file: `${RES}/drawable-xxxhdpi/ic_launcher_monochrome.png`, px: 432, radius: 0, scale: 0.5, bg: "transparent", line: true },
  { file: `${RES}/drawable-xxxhdpi/ic_notification_icon.png`, px: 96, radius: 0, scale: 0.875, bg: "transparent", line: true },
  { file: `${RES}/drawable-xxxhdpi/splash.png`, px: 1200, radius: 0, scale: 0.4 },
];

const svg = (kind: MarkKind, px: number, cls = "mk mk-dark", style = "") =>
  `<svg class="${cls}" style="${style}" viewBox="0 0 200 200" width="${px}" height="${px}">${markInner(kind, `w${px}${kind}`, px)}</svg>`;

const page = (body: string, extra = "") =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${CSS} html,body{margin:0;background:transparent;font:13px system-ui,sans-serif} ${extra}</style></head><body>${body}</body></html>`;

function previewSheet(): string {
  const cell = (label: string, inner: string, bg: string, fg: string) =>
    `<figure style="margin:0;display:grid;justify-items:center;gap:8px;padding:16px;background:${bg};color:${fg};border-radius:14px">${inner}<figcaption>${label}</figcaption></figure>`;
  const tile = (px: number) => `<div style="width:${px}px;height:${px}px;border-radius:${px * 0.22}px;background:${BG};display:grid;place-items:center">${svg("sakshi", Math.round(px * 0.9))}</div>`;
  const themed = (kind: MarkKind, px: number, dark: boolean) => svg(kind, px, dark ? "mk mk-dark" : "mk", dark ? "" : "--background:#fff");
  return `<div style="display:flex;flex-wrap:wrap;gap:12px;padding:12px;background:#777;width:1180px">`
    + cell("app icon 192", tile(192), "#222", "#ddd") + cell("48", tile(48), "#222", "#ddd") + cell("on a light page", tile(64), "#eee", "#333")
    + cell("in the app, still: dark", themed("star", 150, true), BG, "#ddd") + cell("in the app, still: light", themed("star", 150, false), "#fff", "#333")
    + cell("opening the app", svg("yantra", 176).replace(">", `>${yantraPetals()}`), BG, "#ddd")
    + cell("tab 24 · button 18 · corner 20", `<div style="display:flex;gap:18px;align-items:center;color:#f5f3ff">${svg("line", 24, "mk")}${svg("line", 18, "mk")}${svg("line", 20, "mk")}${svg("line", 64, "mk")}</div>`, BG, "#ddd")
    + cell("light", `<div style="display:flex;gap:18px;align-items:center;color:#0f0a1e">${svg("line", 24, "mk")}${svg("line", 18, "mk")}<span style="color:#7c3aed">${svg("line", 22, "mk")}</span>${svg("line", 64, "mk")}</div>`, "#fff", "#333")
    + `</div>`;
}

async function main() {
  const preview = process.argv.includes("--preview");
  const ios = process.argv.includes("--ios");
  const android = process.argv.includes("--android");
  const dir = resolve(".tmp", "icons");
  mkdirSync(dir, { recursive: true });
  const profile = join(dir, "profile");
  rmSync(profile, { recursive: true, force: true });
  const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9338", "--no-first-run", "--hide-scrollbars", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  try {
    let url = "";
    for (let i = 0; i < 50 && !url; i++) {
      await sleep(200);
      const targets = await fetch("http://127.0.0.1:9338/json/list").then((r) => r.json() as Promise<{ type: string; webSocketDebuggerUrl: string }[]>).catch(() => []);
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
    const send = <T>(method: string, params: object = {}) => new Promise<T>((done) => {
      replies.set(++id, done as (result: unknown) => void);
      ws.send(JSON.stringify({ id, method, params }));
    });
    const shoot = async (html: string, width: number, height: number, out: string, dpr = 1) => {
      await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: dpr, mobile: false });
      await send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });   // transparent corners
      await send("Page.navigate", { url: `data:text/html;base64,${Buffer.from(html).toString("base64")}` });
      await sleep(600);
      const shot = await send<{ data: string }>("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 0, width, height, scale: 1 } });   // scale is CSS px; dpr sets the pixel density
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, Buffer.from(shot.data, "base64"));
      console.log("wrote", out);
    };

    if (preview) {
      await shoot(page(previewSheet()), 1204, 520, join(dir, "preview.png"), 2);   // phones draw at 2-3x
    } else {
      for (const icon of ios ? IOS_ICONS : android ? ANDROID_ICONS : ICONS) {
        const mark = "line" in icon && icon.line ? svg("line", Math.round(icon.px * icon.scale), "mk") : svg("sakshi", Math.round(icon.px * icon.scale));
        const body = `<div style="width:${icon.px}px;height:${icon.px}px;border-radius:${icon.px * icon.radius}px;background:${("bg" in icon && icon.bg) || BG};display:grid;place-items:center;color:#fff">${mark}</div>`;
        await shoot(page(body), icon.px, icon.px, icon.file);
        // ponytail: sharp comes in with Next, not from package.json; if it is ever gone, strip the alpha another way.
        if (ios) writeFileSync(icon.file, await (await import("sharp")).default(readFileSync(icon.file)).removeAlpha().png().toBuffer());
      }
      if (!ios && !android) await shoot(page(`<div style="width:96px;height:96px;display:grid;place-items:center;color:#fff">${svg("line", 84, "mk")}</div>`), 96, 96, "public/icons/badge-96.png");
    }
    ws.close();
  } finally {
    chrome.kill();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
