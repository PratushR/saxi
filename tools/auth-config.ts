// Supabase Auth settings for sign-in: 6-digit email codes valid 10 minutes, the code emails, the token hook that puts
// "consent" and "tz" into each login token (the app can't tell who has agreed without it), where a sign-in may send
// people back to, and whatever else .env has the keys for: Google, Resend as the mailer, Cloudflare Turnstile.
// The project is the one in NEXT_PUBLIC_SUPABASE_URL; SITE_URL is the app's own address (https://app.saxi.me for Saxi).
//   npx tsx --env-file=.env tools/auth-config.ts            show the current values (secrets hidden)
//   npx tsx --env-file=.env tools/auth-config.ts --apply    set them; sign-up stays closed (accounts are made by
//                                                           tools/seed.ts and tools/invite.ts)
//   ... --apply --captcha                                   also turn the bot check on (TURNSTILE_SECRET_KEY)
//   ... --apply --captcha --open                            also open sign-up to anyone
const args = new Set(process.argv.slice(2));
const env = (k: string) => process.env[k]?.trim() || undefined;
const need = (k: string) => { const v = env(k); if (!v) throw new Error(`${k} must be set in .env`); return v; };

const ref = new URL(need("NEXT_PUBLIC_SUPABASE_URL")).host.split(".")[0];
const API = `https://api.supabase.com/v1/projects/${ref}/config/auth`;

const codeEmail = (lead: string) => `<div style="font-family:Inter,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a;max-width:480px">
<p>${lead}</p>
<p style="font-size:32px;font-weight:700;letter-spacing:8px;margin:24px 0">{{ .Token }}</p>
<p>It works for 10 minutes. If you didn't ask for it, you can ignore this email.</p>
<p style="color:#777">Saxi · saxi.me</p>
</div>`;

function wanted(): Record<string, unknown> {
  const app = need("SITE_URL").replace(/\/+$/, "");
  // Without a mailer of your own (RESEND_API_KEY), Supabase's built-in one writes: only to the project's own team, 2 an
  // hour, and its email carries a sign-in link instead of the code (the login page takes both).
  const resend = env("RESEND_API_KEY");
  const google = env("GOOGLE_CLIENT_ID");
  return {
    site_url: app,
    // Where a sign-in may send people back to: the app's one address. To try Google or Apple sign-in on localhost,
    // add it by hand for that hour (Saxi's own list lost localhost on 2026-11-28, W5 D4).
    // The second entry is the iPhone app's own return address (app/login/in-app.ts): Google sign-in there runs in
    // Apple's sign-in browser sheet and comes back to the app, not to a web page.
    uri_allow_list: `${app}/**,me.saxi.app://auth`,
    external_email_enabled: true,
    mailer_otp_length: 6,
    mailer_otp_exp: 600,
    hook_custom_access_token_enabled: true,
    hook_custom_access_token_uri: "pg-functions://postgres/public/custom_access_token_hook",
    disable_signup: !args.has("--open"),
    ...(google && {
      external_google_enabled: true,
      external_google_client_id: google,
      external_google_secret: need("GOOGLE_CLIENT_SECRET"),
    }),
    ...(resend && {
      smtp_host: "smtp.resend.com",
      smtp_port: "465",
      smtp_user: "resend",
      smtp_pass: resend,
      smtp_admin_email: env("MAIL_FROM")?.match(/<(.+)>/)?.[1] ?? env("MAIL_FROM") ?? "hello@mail.saxi.me",
      smtp_sender_name: "Saxi",
      rate_limit_email_sent: 30,                 // per hour, whole project
      // The code emails. Supabase's free plan allows its own emails to be changed only with a mailer of your own.
      mailer_subjects_magic_link: "Your Saxi sign-in code",
      mailer_subjects_confirmation: "Your Saxi sign-in code",
      mailer_templates_magic_link_content: codeEmail("Here's your code to sign in to Saxi:"),
      mailer_templates_confirmation_content: codeEmail("Here's your code to start with Saxi:"),
    }),
    ...(args.has("--captcha") && {
      security_captcha_enabled: true,
      security_captcha_provider: "turnstile",
      security_captcha_secret: need("TURNSTILE_SECRET_KEY"),
    }),
  };
}

async function call(method: string, body?: unknown) {
  const res = await fetch(API, {
    method,
    headers: { Authorization: `Bearer ${need("SUPABASE_ACCESS_TOKEN")}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} auth config: ${res.status} ${await res.text()}`);
  return (await res.json()) as Record<string, unknown>;
}

function show(c: Record<string, unknown>) {
  const keys = Object.keys(wanted()).concat("external_google_enabled", "external_apple_enabled", "smtp_host", "smtp_admin_email", "security_captcha_enabled", "security_captcha_provider");
  for (const k of [...new Set(keys)]) {
    let v = c[k];
    if (/secret|pass/.test(k) && v) v = "(set)";
    if (typeof v === "string" && v.length > 70) v = v.slice(0, 70) + "…";
    console.log(k.padEnd(40), JSON.stringify(v));
  }
}

async function main() {
  if (args.has("--apply")) await call("PATCH", wanted());
  show(await call("GET"));
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
