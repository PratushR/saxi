"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { accessLine, type Access } from "@/lib/billing/plans";
import { createClient } from "@/lib/supabase/client";

/**
 * The app's one line about access (lib/billing/plans.ts): a trial's last 3 days, a payment that didn't go through,
 * or access ended. Read from the login token's "access" claim, so it costs no request and shows at once.
 */
export function AccessLine() {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    const supabase = createClient();
    const read = (token?: string) => {
      try {
        const claims = token ? JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) : null;
        setText(accessLine(claims?.access as Access | undefined, new Date()));
      } catch {
        setText(null);
      }
    };
    void supabase.auth.getSession().then(({ data }) => read(data.session?.access_token));
    const { data } = supabase.auth.onAuthStateChange((_event, session) => read(session?.access_token));
    return () => data.subscription.unsubscribe();
  }, []);
  if (!text) return null;
  // The top padding clears an iPhone's status bar in the installed app (the page draws under it: black-translucent).
  return <Link href="/settings#plan" className="block border-b bg-muted px-4 pb-1.5 pt-[calc(env(safe-area-inset-top)+0.375rem)] text-center text-sm">{text}</Link>;
}
