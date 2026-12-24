"use client";

/* eslint-disable @next/next/no-img-element -- the stores' own files (under 11 kB), which their rules want unchanged */
import type { ReactNode } from "react";
import { EyeIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { inApp, inPlayApp } from "@/lib/native";
import { APP_STORE_URL, PLAY_URL, STORE_APPS, storeFor } from "@/lib/stores";

/** Inside either store's app, or the web app on a home screen: there is nothing to install. */
export const isInstalled = () => typeof window !== "undefined"
  && (inApp() || inPlayApp() || matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true);

/**
 * Whose app to offer on this device, or null: this copy has no store apps, or Saxi is installed here already (Apple
 * refuses an app that names another store). Only a browser can tell, so the server's answer is null too.
 */
export const storeHere = () => (STORE_APPS && typeof window !== "undefined" && !isInstalled() ? storeFor(navigator.userAgent, navigator.maxTouchPoints) : null);

/**
 * The last sign-up screen's way to the apps: on a phone its store's badge, on a computer a code for the phone and Saxi
 * Watcher for the computer itself, with what else it can install (`children`). "The same way": Google here and then
 * Apple with a hidden address in the app would make a second, empty account.
 */
export function StoreButtons({ store, children }: { store: "ios" | "android" | "computer"; children?: ReactNode }) {
  if (store === "ios") {
    return (
      <>
        <a href={APP_STORE_URL} className="w-fit"><img src="/stores/app-store.svg" alt="Download on the App Store" width={144} height={48} className="h-12 w-auto" /></a>
        <p className="text-muted-foreground">Sign in there the same way you did here.</p>
      </>
    );
  }
  if (store === "android") {
    // Google's file has an empty border, 41 of its 250 on every side: this shows a badge 48 px high, like Apple's, in line with the words.
    return <a href={PLAY_URL} className="-m-[11.7px] w-fit"><img src="/stores/google-play.png" alt="Get it on Google Play" width={185} height={71} className="h-[71.4px] w-auto" /></a>;
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-1 rounded-2xl bg-muted p-4">
        <img src="/stores/get-saxi-qr.svg" alt="A code to scan: www.saxi.me/app" width={165} height={165} className="mb-2 rounded-lg" />
        <h2 className="font-medium">On your phone</h2>
        <p className="text-sm text-muted-foreground">Scan to get the app. Sign in there the same way you did here.</p>
      </div>
      <div className="flex flex-col gap-1 rounded-2xl bg-muted p-4">
        <EyeIcon className="mb-2 size-8 text-brand" />
        <h2 className="font-medium">On this computer</h2>
        <p className="mb-2 text-sm text-muted-foreground">Your time, tracked by itself.</p>
        <a href="https://www.saxi.me/watcher" target="_blank" rel="noreferrer" className={buttonVariants({ size: "lg" })}>Get Saxi Watcher</a>
        {children}
      </div>
    </div>
  );
}
