"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { flushPending } from "@/lib/capture/upload";
import { guardUser } from "@/lib/device";
import { inPlayApp } from "@/lib/native";
import { createClient } from "@/lib/supabase/client";
import { flushOutbox } from "@/lib/notes/store";

// Same cache names as public/sw.js, which serves them when offline.
const PAGES = "sakshi-pages-v1";
const ASSETS = "sakshi-assets-v1";

/**
 * Store the capture and notes screens and every script/style they load, so the installed app opens them
 * in airplane mode. Needed because the sign-in redirect and in-app navigation never pass through the
 * service worker's page cache. Runs on each online open, so a new deploy replaces the stored copy.
 * ponytail: old build assets are never evicted (~1 MB per deploy); prune if storage ever matters.
 */
async function warmOfflineCache() {
  if (!navigator.onLine || !("caches" in window)) return;
  const pages = await caches.open(PAGES);
  const assets = await caches.open(ASSETS);
  for (const page of ["/capture", "/notes"]) {
    const res = await fetch(page, { redirect: "manual", cache: "no-store" });
    if (res.type === "opaqueredirect" || !res.ok) return;          // signed out: nothing to store
    const html = await res.clone().text();
    await pages.put(page, res);
    const urls = [...new Set(html.match(/\/_next\/static\/[^"'\s)\\]+/g) ?? [])];
    await Promise.all(urls.map(async (u) => (await assets.match(u)) ?? assets.add(u).catch(() => {})));
  }
}

// Every tab of the bottom bar and the top tabs. Their pages are fetched in full when the app opens and again whenever
// the copy gets old (staleTimes.static in next.config.ts), so a tap shows the screen at once instead of grey bars
// while the server answers (his note, 2 Nov: "when the app is clicked, all other tabs… get loaded as well").
const TABS = ["/capture", "/timeline", "/more", "/time", "/time/tasks", "/notes"];

/** Each tab's data into memory, once the first screen has drawn: Hive, the Timer's picks, Tasks and its Today lines. */
function preloadData() {
  void import("@/app/notes/use-notes").then((m) => m.preloadNotes()).catch(() => {});
  void import("@/app/notes/notes-screen").catch(() => {});           // Hive's code, so its first tap doesn't download it
  void import("@/app/notes/use-librarian").then((m) => m.preloadLibrarian()).catch(() => {});
  if (!navigator.onLine) return;
  void import("@/app/time/timer-screen").then((m) => m.fetchStartOn()).catch(() => {});
  void import("@/app/time/tasks/use-tasks").then((m) => m.preloadTasks()).catch(() => {});
  void import("@/app/time/tasks/today-extras").then((m) => m.preloadToday()).catch(() => {});
}

/**
 * Registers the service worker, fills the offline cache, and sends what waited on the phone (captures and
 * note changes) on open, reconnect and resume.
 */
export function AppBoot() {
  const router = useRouter();
  // Fetched again every 30 s, on return to the app and on each page change. A copy goes stale after 60 s, and Next.js
  // doesn't refetch it by itself: a tap after a minute on one tab waited on the server with the old screen still up
  // (his note, 7 Nov: "I tapped Hive… I was still on the Quest tab"). A copy that is still fresh isn't fetched again.
  const path = usePathname();
  useEffect(() => {
    if (location.pathname.startsWith("/login")) return;
    const keep = () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      for (const href of TABS) router.prefetch(href, { kind: "full" } as Parameters<typeof router.prefetch>[1]);
    };
    keep();
    const id = setInterval(keep, 30_000);
    document.addEventListener("visibilitychange", keep);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", keep); };
  }, [router, path]);
  useEffect(() => {
    if (location.pathname.startsWith("/login")) return;
    // Someone else used this device last: their copies are wiped and the app reloads (lib/device.ts).
    void createClient().auth.getSession().then(({ data }) => data.session && guardUser(data.session.user.id)).catch(() => {});
    const t = setTimeout(preloadData, 300);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => { inPlayApp(); }, []);                        // the Play app's first page: remembered before the address changes
  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
    }
    void warmOfflineCache().catch(() => {});
    const flush = () => {
      void flushPending();
      void flushOutbox();
    };
    const onVisible = () => document.visibilityState === "visible" && flush();
    flush();
    window.addEventListener("online", flush);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", flush);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}
