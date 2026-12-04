// The two public forms on saxi.me (request an invite, contact). The site's pages post here, cross-origin, because the
// app holds the server key and the bot check's secret and the site holds neither. Each post must carry a Cloudflare
// Turnstile token; request_access() and submit_contact() can only be run with the server key
// (migration 20261121150000). The hidden "company" field still turns simple bots away quietly.
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";

const ORIGINS = new Set(["https://www.saxi.me", "https://saxi.me"]);
const cors = (request: Request): Record<string, string> => {
  const origin = request.headers.get("origin") ?? "";
  return ORIGINS.has(origin)
    ? { "Access-Control-Allow-Origin": origin, "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type", "Access-Control-Max-Age": "86400", Vary: "Origin" }
    : {};
};

const FAILED = "That didn't go through. Try again in a moment.";
const name = z.string().trim().min(1, "Add your name (up to 120 characters).").max(120, "Add your name (up to 120 characters).");
const email = z.string().trim().toLowerCase().max(254).regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "That email doesn't look right. Check it and try again.");
const optional = (max: number) => z.string().trim().transform((s) => s.slice(0, max) || null).nullish();
const Form = z.discriminatedUnion("form", [
  z.object({
    form: z.literal("request"), name, email,
    pain: z.string().trim().min(1, "Tell me what slips through (up to 1,000 characters).").max(1000, "Tell me what slips through (up to 1,000 characters)."),
    role: z.enum(["Founder", "Freelancer", "Creator", "Employee", "Student", "Other"]).nullish().catch(null),
    tools: optional(300), source: optional(200),
  }),
  z.object({
    form: z.literal("contact"), name, email,
    message: z.string().trim().min(1, "Write a message (up to 5,000 characters).").max(5000, "Write a message (up to 5,000 characters)."),
  }),
]);

/** Cloudflare says whether the token came from a person on our pages. A token works once. */
async function human(token: unknown, ip: string | null): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) throw new Error("TURNSTILE_SECRET_KEY must be set");
  if (typeof token !== "string" || !token || token.length > 4096) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", body: new URLSearchParams({ secret, response: token, ...(ip && { remoteip: ip }) }),
  });
  const out = z.object({ success: z.boolean() }).safeParse(await res.json().catch(() => null));
  return out.success && out.data.success;
}

export function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: cors(request) });
}

export async function POST(request: Request) {
  const reply = (status: number, data: object) => Response.json(data, { status, headers: cors(request) });
  const raw = (await request.json().catch(() => null)) as { company?: unknown; token?: unknown } | null;
  if (raw?.company) return reply(200, { ok: true });           // a bot filled the hidden field
  const body = Form.safeParse(raw);
  if (!body.success) return reply(400, { error: body.error.issues[0]?.message ?? FAILED });
  try {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
    if (!(await human(raw?.token, ip))) return reply(400, { error: "The bot check didn't go through. Reload the page and try again." });
    const d = body.data;
    const db = createAdminClient();
    const { error } = d.form === "request"
      ? await db.rpc("request_access", { p_name: d.name, p_email: d.email, p_pain: d.pain, p_role: d.role ?? null, p_tools: d.tools ?? null, p_source: d.source ?? null })
      : await db.rpc("submit_contact", { p_name: d.name, p_email: d.email, p_message: d.message, p_source: "site" });
    if (!error) return reply(200, { ok: true });
    if (error.code === "54000") return reply(429, { error: d.form === "request" ? "Lots of requests right now. Try again in an hour." : "You've sent a few already. Try again in an hour." });
    console.error(`site ${d.form}:`, error.message);
    return reply(502, { error: FAILED });
  } catch (e) {
    console.error("site form:", e);
    return reply(502, { error: FAILED });
  }
}
