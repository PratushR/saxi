// Dodo's side of billing (DEPLOY_PLAN §3.4a step 1): the two products, their India prices and the webhook endpoint.
// Safe to run again: it finds what's there (products by metadata.saxi_plan, the webhook by its address), makes only
// what's missing and never changes a price that exists (it says where one differs).
//   npx tsx --env-file=.env tools/dodo-setup.ts            test mode: what exists, what's missing (changes nothing)
//   npx tsx --env-file=.env tools/dodo-setup.ts --apply    make what's missing; product ids and the webhook secret go into .env
//   ... --live [--apply]                                    the same on the live account (go-live, step 5)
//   ... --clear-test [--apply]                              go-live: forgets everything Dodo's test account left in Saxi's database
//                                                           (plan rows, deliveries, customer ids, the cancel and withdrawal records)
import { readFileSync, writeFileSync } from "node:fs";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  dodo, dodoEnvName, LocalizedPrice, LocalizedPriceList, PLANS, Product, ProductList, productBody, Webhook, WebhookList,
  WebhookSecret, WEBHOOK_EVENTS, WEBHOOK_PATH, type DodoMode, type Plan,
} from "@/lib/billing/dodo";

const args = new Set(process.argv.slice(2));
const mode: DodoMode = args.has("--live") ? "live" : "test";
const apply = args.has("--apply");
const URL = `https://app.saxi.me${WEBHOOK_PATH}`;
const money = (minor: number, currency: string) => `${currency} ${(minor / 100).toFixed(2)}`;
const env: Record<string, string> = {};
let missing = 0;

async function product(plan: Plan) {
  const want = productBody(plan);
  const all = await dodo(mode, "GET", "/products?recurring=true&page_size=100", ProductList);
  const found = all.items.filter((p) => p.metadata.saxi_plan === plan);
  if (found.length > 1) throw new Error(`${found.length} products are marked saxi_plan=${plan}: archive the extras in Dodo first`);

  let p: Product;
  if (found[0]) p = await dodo(mode, "GET", `/products/${found[0].product_id}`, Product);
  else if (apply) p = await dodo(mode, "POST", "/products", Product, want);
  else { missing++; return console.log(`${want.name}: missing (would make ${money(want.price.price, "USD")} per ${want.price.payment_frequency_interval}, India ${money(PLANS[plan].inr, "INR")})`); }

  const differs = [
    p.price.type !== "recurring_price" && `type ${p.price.type}`,
    p.price.currency !== "USD" && `currency ${p.price.currency}`,
    p.price.price !== want.price.price && `price ${p.price.price}`,
    p.price.tax_inclusive !== true && "tax not included",
    (p.price.payment_frequency_count !== 1 || p.price.payment_frequency_interval !== want.price.payment_frequency_interval)
      && `charged every ${p.price.payment_frequency_count} ${p.price.payment_frequency_interval}`,
    (p.price.subscription_period_count !== 20 || p.price.subscription_period_interval !== "Year")
      && `ends after ${p.price.subscription_period_count} ${p.price.subscription_period_interval}`,
    p.tax_category !== "saas" && `tax category ${p.tax_category}`,
    p.pricing_mode !== "by_country" && `pricing mode ${p.pricing_mode}`,
  ].filter(Boolean);
  console.log(`${want.name}: ${p.product_id} · ${money(p.price.price, p.price.currency)} per ${p.price.payment_frequency_interval}${found[0] ? "" : " · made"}`);
  if (differs.length) console.log(`  ⚠️ differs from the plan: ${differs.join(", ")}`);
  env[dodoEnvName(`PRODUCT_${plan.toUpperCase()}`, mode)] = p.product_id;

  const prices = await dodo(mode, "GET", `/products/${p.product_id}/localized-prices`, LocalizedPriceList);
  let india = prices.items.find((x) => x.country_code === "IN");
  if (!india && apply) {
    india = await dodo(mode, "POST", `/products/${p.product_id}/localized-prices`, LocalizedPrice, { country_code: "IN", currency: "INR", amount: PLANS[plan].inr });
    console.log(`  India: ${money(india.amount, india.currency)} · made`);
  } else if (!india) { missing++; console.log(`  India: missing (would make ${money(PLANS[plan].inr, "INR")})`); }
  else console.log(`  India: ${money(india.amount, india.currency)}${india.amount !== PLANS[plan].inr || india.currency !== "INR" ? " ⚠️ differs from the plan" : ""}`);
}

async function webhook() {
  const all = await dodo(mode, "GET", "/webhooks?limit=100", WebhookList);
  let w = all.data.find((x) => x.url === URL);
  if (!w && !apply) { missing++; return console.log(`Webhook ${URL}: missing (would make it for ${WEBHOOK_EVENTS.length} events)`); }
  const made = !w;
  w ??= await dodo(mode, "POST", "/webhooks", Webhook, { url: URL, description: "Saxi: access from subscriptions, payments, refunds and disputes", filter_types: WEBHOOK_EVENTS });
  const lacks = WEBHOOK_EVENTS.filter((e) => !w!.filter_types?.includes(e));
  if (lacks.length && w.filter_types?.length) {              // no filter at all = every event
    if (apply) w = await dodo(mode, "PATCH", `/webhooks/${w.id}`, Webhook, { filter_types: WEBHOOK_EVENTS });
    else missing++;
  }
  console.log(`Webhook ${URL}: ${w.id}${made ? " · made" : ""}${w.disabled ? " ⚠️ disabled" : ""}${lacks.length && w.filter_types?.length ? (apply ? " · events updated" : ` ⚠️ lacks ${lacks.join(", ")}`) : ""}`);
  if (apply) env[dodoEnvName("WEBHOOK_SECRET", mode)] = (await dodo(mode, "GET", `/webhooks/${w.id}/secret`, WebhookSecret)).secret;
}

/** Sets NAME=value lines in .env (replaced in place, or added at the end). Values are never printed. */
function saveEnv(pairs: Record<string, string>) {
  let text = readFileSync(".env", "utf8");
  for (const [k, v] of Object.entries(pairs)) {
    const line = new RegExp(`^${k}=.*$`, "m");
    text = line.test(text) ? text.replace(line, () => `${k}=${v}`) : `${text.replace(/\s*$/, "\n")}${k}=${v}\n`;
  }
  writeFileSync(".env", text);
}

/**
 * Before the app is pointed at Dodo's live account: test customers and subscriptions don't exist there, and a test
 * withdrawal would count as the person's one withdrawal. Free time (source comp) and trial emails are kept.
 */
async function clearTest() {
  const db = createAdminClient();
  const sets = [
    ["plan rows", () => db.from("entitlements").delete({ count: "exact" }).eq("source", "dodo"), () => db.from("entitlements").select("id", { count: "exact", head: true }).eq("source", "dodo")],
    ["deliveries", () => db.from("billing_events").delete({ count: "exact" }).gte("id", 0), () => db.from("billing_events").select("id", { count: "exact", head: true })],
    ["customer ids", () => db.from("accounts").update({ dodo_customer_id: null }, { count: "exact" }).not("dodo_customer_id", "is", null), () => db.from("accounts").select("user_id", { count: "exact", head: true }).not("dodo_customer_id", "is", null)],
    ["cancel and withdrawal records", () => db.from("email_sends").delete({ count: "exact" }).or("key.like.cancel:%,key.like.withdrawal:%"), () => db.from("email_sends").select("key", { count: "exact", head: true }).or("key.like.cancel:%,key.like.withdrawal:%")],
  ] as const;
  for (const [name, remove, count] of sets) {
    const r = await (apply ? remove() : count());
    if (r.error) throw r.error;
    console.log(`${name}: ${r.count ?? 0}${apply ? " cleared" : ""}`);
  }
  if (!apply) console.log("\nShowing only. Clear them: npx tsx --env-file=.env tools/dodo-setup.ts --clear-test --apply");
}

async function main() {
  if (args.has("--clear-test")) return clearTest();
  console.log(`Dodo ${mode} mode${apply ? "" : " (showing only; --apply makes what's missing)"}\n`);
  await product("monthly");
  await product("yearly");
  await webhook();
  if (apply) {
    saveEnv(env);
    console.log(`\n.env now holds: ${Object.keys(env).join(", ")}`);
  } else if (missing) console.log(`\n${missing} missing. Make them: npx tsx --env-file=.env tools/dodo-setup.ts${mode === "live" ? " --live" : ""} --apply`);
  else console.log("\nNothing missing.");
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
