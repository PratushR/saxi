import { ANDROID_APP } from "@/lib/native";

/**
 * The site's word that the Android app (android/) is its own (Digital Asset Links). With it the phone's browser shows
 * the site full screen inside the app, without an address bar, and Android hands the app the links its manifest names.
 * ANDROID_CERT_SHA256: who may sign the app, as SHA-256 fingerprints, comma list: Play's app signing key, and the
 * upload key for builds put on a phone by hand. Empty, as on a copy with no Android app: 404.
 */
export function GET() {
  const prints = (process.env.ANDROID_CERT_SHA256 ?? "").split(",").map((p) => p.trim().toUpperCase()).filter((p) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(p));
  if (!prints.length) return new Response("Not found", { status: 404 });
  return Response.json(
    [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: ANDROID_APP, sha256_cert_fingerprints: prints } }],
    { headers: { "cache-control": "public, max-age=300" } },
  );
}
