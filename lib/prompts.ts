import { readFileSync } from "node:fs";
import { join } from "node:path";
import { currentPerson, type Person } from "@/lib/person";

/** Load a versioned prompt from prompts/: returns its id (from the header) and body. */
export function loadPrompt(name: string): { id: string; body: string } {
  const raw = readFileSync(join(process.cwd(), "prompts", `${name}.md`), "utf8").replace(/\r\n/g, "\n");
  const m = raw.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!m) throw new Error(`prompts/${name}.md has no --- header ---`);
  const id = m[1].match(/^id:\s*(.+)$/m)?.[1].trim() ?? name;
  return { id, body: m[2].trim() };
}

/** Fills {{name}} and {{about}}; a line holding {{about}} is left out when they wrote nothing about themselves. */
export function personalize(body: string, who: Person): string {
  const about = who.about.trim().replace(/\s+/g, " ").replace(/"/g, "'");
  return body.split("\n").filter((line) => about || !line.includes("{{about}}")).join("\n")
    .replaceAll("{{name}}", who.name).replaceAll("{{about}}", about);
}

/** A prompt written about the user ({{name}}, {{about}}, they/them), filled in for the current user. */
export async function personalPrompt(name: string): Promise<{ id: string; body: string }> {
  const prompt = loadPrompt(name);
  return { ...prompt, body: personalize(prompt.body, await currentPerson()) };
}

export function loadJson<T = unknown>(name: string): T {
  return JSON.parse(readFileSync(join(process.cwd(), "prompts", name), "utf8")) as T;
}
