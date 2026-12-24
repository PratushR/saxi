import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { settingsPart } from "@/lib/after-sign-in";
import { TERMS_VERSION } from "@/lib/legal";

const WELCOME = "/login/welcome";
const LINK = "/link";

/** Refresh the auth session on every page request and send signed-out visitors to /login. */
export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookieOptions: { secure: process.env.NODE_ENV === "production" },   // the library's default has no Secure flag (W5)
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          Object.entries(headers ?? {}).forEach(([key, value]) => response.headers.set(key, value));
        },
      },
    },
  );

  // Do not run code between createServerClient and getClaims (Supabase SSR guide).
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims);
  const path = request.nextUrl.pathname;
  const go = (pathname: string, hash = "") => {
    const url = request.nextUrl.clone();
    url.pathname = pathname;
    url.search = request.nextUrl.searchParams.has("play") ? "?play" : "";   // the Play app's mark (lib/native.ts) survives every trip: without it Plan would sell inside the app
    url.hash = hash;
    return NextResponse.redirect(url);
  };

  if (path.startsWith("/auth/")) return response;              // the Google sign-in lands here before it has a session
  if (!signedIn) {
    if (path === "/login") {
      // A friend's link (saxi.me/r/<code> → /login?ref=<code>): the code waits in a cookie until their first "I agree"
      // (app/api/consent), 30 days at most.
      const ref = request.nextUrl.searchParams.get("ref")?.toLowerCase();
      if (ref && /^[0-9a-f]{8}$/.test(ref)) response.cookies.set("ref", ref, { path: "/", maxAge: 30 * 86_400, sameSite: "lax", secure: true, httpOnly: true });
      return response;
    }
    const res = go("/login");
    // Saxi Watcher opened /link?code=… on a computer that isn't signed in: the code waits in a cookie through sign-in.
    const code = path === LINK ? request.nextUrl.searchParams.get("code") : null;
    if (code && /^[A-Za-z0-9]{8}$/.test(code)) res.cookies.set("link", code, { path: "/", maxAge: 900, sameSite: "lax", secure: true, httpOnly: true });
    return res;
  }
  // Signed in: the Before we start screen until they've agreed to the current Terms (the token's "consent" claim).
  const agreed = data?.claims?.consent === TERMS_VERSION;
  const linking = request.cookies.get("link")?.value;
  const part = settingsPart(request.cookies.get("next")?.value);
  if (path === WELCOME) {
    if (agreed) return go("/capture");                         // the onboarding after it needs no reload
  } else if (!agreed) return go(WELCOME);
  else if (linking) {                                          // back to the computer they were linking
    const url = request.nextUrl.clone();
    url.pathname = LINK;
    url.search = `?code=${encodeURIComponent(linking)}`;
    const res = path === LINK ? response : NextResponse.redirect(url);
    res.cookies.delete("link");
    return res;
  } else if (part && (path === "/capture" || path === "/login") && request.headers.get("sec-fetch-mode") !== "cors") {
    // On to the part of Settings they had to sign in for (lib/after-sign-in.ts). Only when a page is opened: the app also
    // fetches /capture ahead of time (components/app-boot.tsx), and that would use the word up unseen.
    const res = go("/settings", `#${part}`);
    res.cookies.delete("next");
    return res;
  } else if (path.startsWith("/login")) return go("/capture");
  // The phone dates things in the user's zone: lib/time reads this cookie (the token's "tz" claim, from settings).
  const tz = data?.claims?.tz;
  if (typeof tz === "string" && request.cookies.get("tz")?.value !== tz) {
    response.cookies.set("tz", tz, { path: "/", maxAge: 400 * 86_400, sameSite: "lax", secure: true });
  }
  return response;
}
