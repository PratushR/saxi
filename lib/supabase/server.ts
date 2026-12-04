import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import { claimSlot, isOwnerEmail } from "@/lib/request-user";

/** Server client from the request cookies: acts as the signed-in user, so RLS applies. */
export async function createClient() {
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: { secure: process.env.NODE_ENV === "production" },   // the library's default has no Secure flag (W5)
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {
            // Called from a Server Component; proxy.ts refreshes sessions, so this is safe to ignore.
          }
        },
      },
    },
  );
}

/**
 * A request that a script on another address made, not the app itself and not someone opening a link. The session
 * cookie is SameSite=Lax, which stops other sites but not www.saxi.me or any other *.saxi.me: to a browser those are
 * the same site, so a script there could post to the API as the visitor (W5). Browsers say where a request came from
 * in Sec-Fetch-Site; a request without the header (an old browser, a tool) is let through as before.
 */
export function fromAnotherSite(h: { get(name: string): string | null }) {
  const site = h.get("sec-fetch-site");
  return (site === "same-site" || site === "cross-site") && h.get("sec-fetch-mode") !== "navigate";
}

/**
 * The signed-in user's id, or null. Verifies the JWT (getClaims), unlike getSession. Also makes the rest of the
 * request run as that user: their time zone (the token's "tz" claim) for lib/time, and whether they're the owner.
 * Null also for a signed-in browser when another site's script made the request (fromAnotherSite).
 */
export async function getUserId(supabase?: Awaited<ReturnType<typeof createClient>>) {
  const fill = claimSlot();                                   // before any await, so the caller's context gets it
  const client = supabase ?? (await createClient());
  const { data } = await client.auth.getClaims();
  const claims = data?.claims;
  const id = (claims?.sub as string | undefined) ?? null;
  if (!id) return null;
  const h = await headers();
  if (fromAnotherSite(h)) return null;
  const ip = h.get("x-forwarded-for")?.split(",")[0]?.trim() || undefined;   // per-IP caps (lib/usage.ts)
  fill({ id, tz: typeof claims?.tz === "string" ? claims.tz : undefined, owner: isOwnerEmail(claims?.email), ip });
  return id;
}
