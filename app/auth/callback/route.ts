import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

/**
 * Google and Apple send people back here with a one-time code (PKCE); swapping it sets the session cookies. Then /capture,
 * which the proxy turns into the Before we start screen for anyone who hasn't agreed yet. A refusal (sign-up still
 * closed, a cancelled Google or Apple screen) goes back to /login with Supabase's reason for the page to put in plain words.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  let reason = url.searchParams.get("error_description") ?? url.searchParams.get("error") ?? "";
  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL("/capture", url.origin));
    reason = error.message;
  }
  const back = new URL("/login", url.origin);
  back.searchParams.set("error", reason || "no code");
  return NextResponse.redirect(back);
}
