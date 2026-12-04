// Renders the guide clips (video/guides/src/*.html, HyperFrames) to public/guides/<clip>-<light|dark>.mp4: silent,
// small (H.264, CRF 34, fast start) so they open at once in the app. Run it after changing a clip, then commit public/guides.
// Run: npx tsx tools/render-guides.ts                 every clip, both themes
//      npx tsx tools/render-guides.ts timer keys      only these
// Needs ffmpeg on PATH. HyperFrames checks/snapshots read index.html, so each clip is copied there first.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const DIR = resolve("video/guides");
const OUT = resolve("public/guides");
const TMP = resolve(".tmp/guides");
const run = (cmd: string, args: string[], cwd = DIR) => execFileSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });

const all = readdirSync(join(DIR, "src")).filter((f) => f.endsWith(".html")).map((f) => f.slice(0, -5));
const clips = process.argv.slice(2).length ? process.argv.slice(2) : all;
const unknown = clips.filter((c) => !all.includes(c));
if (unknown.length) throw new Error(`No such clip: ${unknown.join(", ")} (have: ${all.join(", ")})`);

mkdirSync(OUT, { recursive: true });
mkdirSync(TMP, { recursive: true });
for (const clip of clips) {
  copyFileSync(join(DIR, "src", `${clip}.html`), join(DIR, "index.html"));
  for (const theme of ["light", "dark"]) {
    const raw = join(TMP, `${clip}-${theme}.mp4`), out = join(OUT, `${clip}-${theme}.mp4`);
    run("npx", ["hyperframes", "render", "--quiet", "-q", "delivery", "--variables", `"${JSON.stringify({ theme }).replace(/"/g, '\\"')}"`, "-o", `"${raw}"`]);
    run("ffmpeg", ["-y", "-loglevel", "error", "-i", `"${raw}"`, "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "34",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", `"${out}"`]);
    console.log(`${clip}-${theme}.mp4  ${Math.round(statSync(out).size / 1024)} KB`);
  }
}
