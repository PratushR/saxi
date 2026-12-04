"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { TrackAction, Tracking } from "@/lib/autotrack/activity";
import { newestFirst, type ProjectRef, type Session } from "@/lib/timer/session";
import { useLoading } from "@/components/corner-mark";
import { PROJECTS_CHANGED } from "@/components/project-select";

/** One change to a session. project_id null = no project. New words (description) get summarised again. */
export type Changes = {
  description?: string;
  focus_level?: number | null;
  effective_seconds?: number | null;
  input_mode?: "text" | "voice";
  started_at?: string;
  ended_at?: string;
  project_id?: string | null;
};

/** The bottom bar listens for this, so its running clock appears and goes the moment the timer starts or stops. */
export const timerChanged = () => window.dispatchEvent(new Event("sakshi:timer"));

async function call(url: string, init?: RequestInit) {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `The server answered ${res.status}`);
  return json;
}
const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const why = (e: unknown) => (e instanceof Error ? e.message : "");

type Snapshot = { running: Session | null; sessions: Session[]; projects: ProjectRef[]; tracking: Tracking | null; loadedAt: Date | null };
// The last state per range in this tab: the Timer and Reports show it at once when opened again, then refresh (before,
// each visit waited on the network; 2026-10-20). Only ever set in the browser.
const last = new Map<string, Snapshot>();

/**
 * Sessions since `from`, the running timer and the projects, plus every action the Timer and Reports screens
 * share. Changes show at once and the server's row replaces the guess; summaries land when they land. Reloads on
 * focus, so a timer started on the laptop shows up on the phone.
 */
export function useSessions(from: string) {
  const [running, setRunning] = useState<Session | null>(() => last.get(from)?.running ?? null);
  const [sessions, setSessions] = useState<Session[]>(() => last.get(from)?.sessions ?? []);
  const [projects, setProjects] = useState<ProjectRef[]>(() => last.get(from)?.projects ?? []);
  const [loading, setLoading] = useState(() => !last.has(from));
  useLoading(loading);                                  // the corner mark, if this takes longer than 0.3 s
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [tracking, setTracking] = useState<Tracking | null>(() => last.get(from)?.tracking ?? null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(() => last.get(from)?.loadedAt ?? null);
  const [dataFrom, setDataFrom] = useState(() => (last.has(from) ? from : null));   // the range the state above is for
  useEffect(() => { if (dataFrom) last.set(dataFrom, { running, sessions, projects, tracking, loadedAt }); });
  const refiles = useRef(0);

  const mark = (id: string, on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const replace = (s: Session) => setSessions((prev) => prev.map((x) => (x.id === s.id ? s : x)).sort(newestFirst));

  // Bumping `version` reloads; a response for an older version is ignored.
  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let current = true;
    let again = 0;
    call(`/api/time/sessions?from=${encodeURIComponent(from)}`)
      .then((data) => {
        if (!current) return;
        setRunning(data.running);
        setSessions(data.sessions);
        setProjects(data.projects);
        setTracking(data.tracking ?? null);
        setLoadedAt(new Date());
        setDataFrom(from);
        setError(null);
        // The PC's last stretch is being filed right now: look again soon (3 times at most per visit).
        if (data.tracking?.filing && refiles.current < 3) {
          refiles.current += 1;
          again = window.setTimeout(load, 20_000);
        }
      })
      .catch((e) => current && setError(`Couldn't load your sessions. ${why(e)}`))
      .finally(() => current && setLoading(false));
    return () => { current = false; clearTimeout(again); };
  }, [from, version, load]);

  // The timer started or stopped elsewhere (the break bell): look again. Its own start and stop don't count.
  const own = useRef(false);
  const changed = () => { own.current = true; timerChanged(); own.current = false; };   // dispatch runs the listeners in between
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && load();
    const onTimer = () => { if (!own.current) load(); };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(PROJECTS_CHANGED, load);           // a project added, renamed, merged or closed in a picker
    window.addEventListener("sakshi:timer", onTimer);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(PROJECTS_CHANGED, load);
      window.removeEventListener("sakshi:timer", onTimer);
    };
  }, [load]);

  /** Start, optionally on a task (the session takes its name and project). */
  const start = async (itemId?: string) => {
    setPending(true);
    try {
      setRunning((await call("/api/time/start", json("POST", itemId ? { item_id: itemId } : {}))).running);
      setError(null);
      changed();
    } catch (e) {
      setError(`The timer didn't start. ${why(e)}`);
    } finally {
      setPending(false);
    }
  };

  /** Returns the stopped session, so the screen can ask what it was. */
  const stop = async (): Promise<Session | null> => {
    setPending(true);
    try {
      const { session } = await call("/api/time/stop", { method: "POST" });
      setRunning(null);
      setSessions((prev) => [session, ...prev].sort(newestFirst));
      setError(null);
      changed();
      return session;
    } catch (e) {
      setError(`The timer didn't stop. ${why(e)}`);
      load();
      return null;
    } finally {
      setPending(false);
    }
  };

  const patch = async (id: string, body: object) => {
    mark(id, true);
    try {
      const res = await call(`/api/time/sessions/${id}`, json("PATCH", body));
      replace(res.session);
      if (res.session.project_id && !projects.some((p) => p.id === res.session.project_id)) load();   // a new project
      setError(res.warning ? `Saved. The summary didn't go through: ${res.warning}` : null);
    } catch (e) {
      setError(`That change didn't save. ${why(e)}`);
      load();
    } finally {
      mark(id, false);
    }
  };

  const update = (s: Session, c: Changes) => {
    setSessions((prev) => prev.map((x): Session => x.id !== s.id ? x : {
      ...x, ...c,
      ...(c.description !== undefined && {
        description: c.description.trim() || null, ai_status: c.description.trim() ? "pending" : "skipped",
      }),
    }).sort(newestFirst));
    return patch(s.id, c);
  };

  /** Time he didn't track; the words follow as a change, so they're summarised like any session's. Returns why not, or null. */
  const create = async (from: string, to: string, words: string, voice: boolean): Promise<string | null> => {
    try {
      const { session } = await call("/api/time/sessions", json("POST", { started_at: from, ended_at: to }));
      setSessions((prev) => [session, ...prev].sort(newestFirst));
      if (words.trim()) void update(session, { description: words, input_mode: voice ? "voice" : "text" });
      return null;
    } catch (e) {
      return why(e) || "That time wasn't added.";
    }
  };

  const remove = async (s: Session) => {
    setSessions((prev) => prev.filter((x) => x.id !== s.id));
    try {
      await call(`/api/time/sessions/${s.id}`, { method: "DELETE" });
    } catch (e) {
      setError(`That session wasn't deleted. ${why(e)}`);
      load();
    }
  };

  /** After a session on a task: tick the task off, or take the tick back (logged like any tick in Tasks). */
  const tickTask = (itemId: string, done = true) =>
    call(`/api/tasks/${itemId}`, json("PATCH", { status: done ? "done" : "open" }))
      .catch((e) => setError(`The task wasn't ${done ? "ticked off" : "unticked"}. ${why(e)}`));

  /** Automatic tracking: pause it for an hour, turn it off or on again, read the screen or not. */
  const track = async (action: TrackAction) => {
    try {
      await call("/api/activity/tracking", json("POST", { action }));
      load();
    } catch (e) {
      setError(`That didn't go through. ${why(e)}`);
    }
  };

  return {
    running, sessions, projects, loading, pending, error, setError, busy, start, stop, update, create, remove, tickTask,
    tracking, loadedAt, track,
    summariseAgain: (s: Session) => patch(s.id, { regenerate: true }),
    addProject: (s: Session, name: string) => patch(s.id, { add_project: name }),
  };
}
