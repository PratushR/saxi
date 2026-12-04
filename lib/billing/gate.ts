// Who may use the billing routes. off: nobody (the routes answer 404, as if they weren't there). test and pilot:
// admins and the emails in BILLING_TESTERS (Dodo's test account, then its live one). live: anyone signed in.
import { TERMS_VERSION } from "@/lib/legal";
import { headers } from "next/headers";
import { createClient, fromAnotherSite } from "@/lib/supabase/server";
import { billingMode, billingOpen, type DodoMode } from "./dodo";

/** `agreed`: the login token says they agreed to the current Terms (the checkout asks for it; the screens ask everyone). */
export type BillingUser = { userId: string; email: string; mode: DodoMode; agreed: boolean };

export async function billingUser(): Promise<BillingUser | Response> {
  const mode = billingMode();
  if (mode === "off") return Response.json({ error: "Not found" }, { status: 404 });
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const userId = data?.claims?.sub;
  const email = data?.claims?.email;
  if (typeof userId !== "string" || typeof email !== "string" || fromAnotherSite(await headers())) return Response.json({ error: "Sign in first" }, { status: 401 });
  if (!billingOpen()) {
    const testers = (process.env.BILLING_TESTERS ?? "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
    if (!testers.includes(email.toLowerCase())) {
      const admin = await supabase.from("user_roles").select("role").eq("role", "admin").maybeSingle();
      if (!admin.data) return Response.json({ error: "Not found" }, { status: 404 });
    }
  }
  return { userId, email, mode, agreed: data?.claims?.consent === TERMS_VERSION };
}
