import { cleanCode } from "@/lib/pc-token";
import { createAdminClient } from "@/lib/supabase/admin";
import { LinkForm } from "./link-form";

export const metadata = { title: "Link a computer · Saxi" };

/**
 * Where Saxi Watcher sends the browser after it's installed: /link?code=… (desktop/saxi-watcher.py `link`). The
 * signed-in person sees which computer is asking and what it will send, and says yes (PUT /api/pc/link). Signed out,
 * the proxy keeps the code through sign-in. A code waits 15 minutes.
 */
export default async function LinkPage({ searchParams }: PageProps<"/link">) {
  const raw = (await searchParams).code;
  const code = cleanCode(Array.isArray(raw) ? raw[0] : raw);
  const { data } = code.length === 8
    ? await createAdminClient().from("pc_links").select("device, os").eq("code", code).is("user_id", null)
      // eslint-disable-next-line react-hooks/purity -- a server page, rendered once per request: "now" is the request's own time
      .gt("created_at", new Date(Date.now() - 15 * 60_000).toISOString()).maybeSingle()
    : { data: null };

  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-4 py-8">
      {data ? <LinkForm code={code} device={data.device} os={data.os} /> : (
        <>
          <h1 className="text-2xl font-semibold">That link isn&apos;t waiting any more</h1>
          <p>Open Saxi Watcher on your computer again and it brings you back here with a fresh one.</p>
          <p className="text-muted-foreground">
            Not on your computer yet? Get it at <a href="https://www.saxi.me/watcher" className="underline">saxi.me/watcher</a>.
          </p>
        </>
      )}
    </main>
  );
}
