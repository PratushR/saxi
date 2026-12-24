"use client";

import { useState, useSyncExternalStore } from "react";
import { PlayIcon, SmartphoneIcon } from "lucide-react";
import { GuideSheet } from "@/components/guides";
import { storeHere } from "@/components/store-buttons";
import { GUIDE_GROUPS, type GuideId } from "@/lib/guides";
import { GET_APP_URL, STORE_APPS } from "@/lib/stores";

const never = () => () => {};

/**
 * More → Cheatcodes: every guide clip, by mode (his note of 31 Oct). A tap plays it in a sheet. Where Saxi has store
 * apps, "Get the app" stands in for the phones' three install clips, and only a browser shows it.
 */
export default function CheatcodesPage() {
  const [open, setOpen] = useState<GuideId | null>(null);
  const store = useSyncExternalStore(never, storeHere, () => null);   // null from the server, which can't tell an app from a browser
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-2 pt-3 pb-8">
      <h1 className="px-2 pb-2 text-2xl font-semibold tracking-tight">Cheatcodes</h1>
      {GUIDE_GROUPS.map((group) => (
        <section key={group.label} className="pt-3">
          <h2 className="px-3 pb-1 text-sm font-medium text-muted-foreground">{group.label}</h2>
          {group.label === "Get set up" && store && (
            <a href={GET_APP_URL} target="_blank" rel="noreferrer" className="flex items-center gap-4 rounded-xl px-3 py-3 text-[15px] font-medium hover:bg-muted">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-muted text-brand"><SmartphoneIcon className="size-4" /></span>
              Get the app
            </a>
          )}
          {group.guides.filter((g) => !STORE_APPS || !/^install-(android|iphone)/.test(g.id)).map((g) => (
            <button key={g.id} type="button" onClick={() => setOpen(g.id)}
              className="flex w-full items-start gap-4 rounded-xl px-3 py-3 text-left hover:bg-muted">
              <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-muted text-brand"><PlayIcon className="size-4 fill-current" /></span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium">{g.title}</span>
                <span className="block text-sm text-muted-foreground">{g.line}</span>
              </span>
            </button>
          ))}
        </section>
      ))}
      {open && <GuideSheet id={open} onClose={() => setOpen(null)} />}
    </main>
  );
}
