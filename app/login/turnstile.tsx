"use client";

import { useEffect, useRef } from "react";

type Api = {
  render: (el: HTMLElement, o: Record<string, unknown>) => string;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
declare global { interface Window { turnstile?: Api } }

const SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let loading: Promise<void> | null = null;
function load(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  loading ??= new Promise((done, fail) => {
    const s = document.createElement("script");
    s.src = SRC;
    s.async = true;
    s.onload = () => done();
    s.onerror = () => { loading = null; fail(new Error("Turnstile didn't load")); };
    document.head.appendChild(s);
  });
  return loading;
}

/**
 * Cloudflare's bot check for the email code (Supabase checks the token). Invisible unless Cloudflare needs a tap.
 * A token works once: `reset` (bumped by the parent after each use) asks for a fresh one.
 */
export function Turnstile({ onToken, reset }: { onToken: (token: string) => void; reset: number }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useRef<string | null>(null);
  const cb = useRef(onToken);
  useEffect(() => { cb.current = onToken; });

  useEffect(() => {
    const sitekey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    if (!sitekey) return;
    let gone = false;
    load().then(() => {
      if (gone || !box.current || !window.turnstile) return;
      id.current = window.turnstile.render(box.current, {
        sitekey,
        appearance: "interaction-only",
        size: "flexible",
        theme: "auto",
        callback: (t: string) => cb.current(t),
        "expired-callback": () => cb.current(""),
        "error-callback": () => cb.current(""),
      });
    }).catch(() => {});
    return () => {
      gone = true;
      if (id.current) window.turnstile?.remove(id.current);
      id.current = null;
    };
  }, []);

  useEffect(() => {
    if (reset && id.current) { cb.current(""); window.turnstile?.reset(id.current); }
  }, [reset]);

  return <div ref={box} />;
}
