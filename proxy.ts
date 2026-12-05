import type { NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    // Pages only. API routes check auth themselves (401, not a redirect); static files, PWA assets and the guide clips skip it.
    "/((?!api|_next/static|_next/image|favicon.ico|icons/|voice/|guides/|.well-known/|manifest.webmanifest|sw.js).*)",
  ],
};
