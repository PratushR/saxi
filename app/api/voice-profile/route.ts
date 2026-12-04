import { z } from "zod";
import { addToProfile } from "@/lib/notes/learn";
import { pcOwner, unknownPc } from "@/lib/pc-token";
import { createAdminClient } from "@/lib/supabase/admin";
import { oops } from "@/lib/oops";

/**
 * The voice profile for the PC's F9 dictation (dictate.py), which has no browser sign-in: it sends
 * `Authorization: Bearer <token>` (made by tools/link-pc.ts; only its hash is stored).
 * GET → { vocabulary, corrections }. POST { vocabulary?, corrections? } adds what the PC learned (no
 * duplicates, safe to repeat) → the full profile, which the PC then mirrors, so deletions made in the app reach it.
 */
const Add = z.object({
  vocabulary: z.array(z.string().trim().min(1).max(200)).max(500).default([]),
  corrections: z.array(z.string().trim().regex(/^.+ => .+$/).max(400)).max(500).default([]),
});

type Owner = { user_id: string; vocabulary: string[] | null; corrections: string[] | null };
// Only the token tools/link-pc.ts made: a computer linked in the browser (Saxi Watcher) never reads or writes the profile.
const owner = async (request: Request) => (await pcOwner(request, "vocabulary, corrections", false)) as Owner | null;

export async function GET(request: Request) {
  const s = await owner(request);
  if (!s) return unknownPc();
  return Response.json({ vocabulary: s.vocabulary ?? [], corrections: s.corrections ?? [] });
}

export async function POST(request: Request) {
  const s = await owner(request);
  if (!s) return unknownPc();
  const add = Add.safeParse(await request.json().catch(() => null));
  if (!add.success) return Response.json({ error: "Send { vocabulary: [], corrections: [\"heard => meant\"] }" }, { status: 400 });
  const profile = {
    vocabulary: addToProfile(s.vocabulary ?? [], add.data.vocabulary),
    corrections: addToProfile(s.corrections ?? [], add.data.corrections),
  };
  const { error } = await createAdminClient().from("settings").update(profile).eq("user_id", s.user_id);
  if (error) return oops("voice-profile", error);
  return Response.json(profile);
}
