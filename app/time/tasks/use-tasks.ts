"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Order, Task } from "@/lib/tasks";
import { useLoading } from "@/components/corner-mark";
import { PROJECTS_CHANGED } from "@/components/project-select";

export type List = { id: string; name: string };
export type Changes = Partial<Pick<Task, "title" | "notes" | "project_id" | "due_date" | "due_time" | "repeat">>
  & { status?: "done" | "open" | "dropped" | "restore"; decided?: boolean };

async function call(url: string, init?: RequestInit) {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `The server answered ${res.status}`);
  return json;
}
const send = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const why = (e: unknown) => (e instanceof TypeError ? "No connection right now." : e instanceof Error ? e.message : "");   // the browser's own words are "Failed to fetch"
// Each task's latest change on its way: the next one waits for it, or an Undo could reach the server before its tick.
const sending = new Map<string, Promise<void>>();

// The last state of the Tasks screen in this tab: opening it again shows that at once while it refreshes, as Keep
// does (before, it waited ~1 s on the network every time; 2026-10-20). Only ever set in the browser.
let last: { tasks: Task[]; lists: List[]; picks: string[]; order: Order | null; timer: { running: boolean; item_id: string | null } } | null = null;
/** Called when the app opens (components/app-boot.tsx), so Tasks has its list before it's first tapped. */
export async function preloadTasks() {
  if (last) return;
  const d = await call("/api/tasks");
  last ??= { tasks: d.tasks, lists: d.lists, picks: d.picks ?? [], order: d.order ?? null, timer: d.timer };
}

/**
 * Tasks, lists, today's picks and the timer's task, plus every action of the Tasks screen. Edits show at once and
 * the server's row replaces the guess; status changes reload, because ticking can add a repeat and tick subtasks.
 */
export function useTasks() {
  const router = useRouter();
  const [tasks, setTasks] = useState<Task[]>(() => last?.tasks ?? []);
  const [lists, setLists] = useState<List[]>(() => last?.lists ?? []);
  const [picks, setPicks] = useState<string[]>(() => last?.picks ?? []);
  const [order, setOrder] = useState<Order | null>(() => last?.order ?? null);
  const [timer, setTimer] = useState<{ running: boolean; item_id: string | null }>(() => last?.timer ?? { running: false, item_id: null });
  const [loading, setLoading] = useState(() => !last);
  useEffect(() => { if (!loading) last = { tasks, lists, picks, order, timer }; });
  useLoading(loading);                                  // the corner mark, if this takes longer than 0.3 s
  const [error, setError] = useState<string | null>(null);

  const [version, setVersion] = useState(0);              // bump to reload; a stale response is ignored
  const load = useCallback(() => setVersion((v) => v + 1), []);
  useEffect(() => {
    let current = true;
    call("/api/tasks")
      .then((d) => {
        if (!current) return;
        setTasks((prev) => d.tasks.map((t: Task) => (sending.has(t.id) ? prev.find((x) => x.id === t.id) ?? t : t)));   // asked for before a change that is still on its way
        setLists(d.lists);
        setPicks(d.picks ?? []);
        setOrder(d.order ?? null);
        setTimer(d.timer);
        setError((now) => (now?.startsWith("Couldn't load") ? null : now));   // "That change didn't save" stays to be read
      })
      .catch((e) => current && setError((now) => (now?.includes("didn't save") ? now : `Couldn't load your tasks. ${why(e)}`)))
      .finally(() => current && setLoading(false));
    return () => { current = false; };
  }, [version]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(PROJECTS_CHANGED, load);           // a project added, renamed, merged or closed in a picker
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(PROJECTS_CHANGED, load);
    };
  }, [load]);

  const fail = (what: string) => (e: unknown) => {
    setError(`${what} didn't save. ${why(e)}`);
    load();
  };
  const upsert = (t: Task) => setTasks((prev) => (prev.some((x) => x.id === t.id) ? prev.map((x) => (x.id === t.id ? t : x)) : [t, ...prev]));

  const create = (fields: Partial<Task> & { title: string }) =>
    call("/api/tasks", send("POST", fields)).then((r) => { upsert(r.task); return r.task as Task; }).catch(fail("The task"));

  const update = (task: Task, changes: Changes) => {
    const { decided, ...fields } = changes;
    const guess: Task = { ...task, ...fields, status: changes.status === "restore" ? "open" : changes.status ?? task.status } as Task;
    if (decided) guess.decided_pushes = guess.times_pushed + (fields.due_date && task.due_date && fields.due_date > task.due_date ? 1 : 0);
    if (changes.status === "done") guess.completed_at = new Date().toISOString();
    upsert(guess);
    const sent: Promise<void> = Promise.resolve(sending.get(task.id))
      .then(() => call(`/api/tasks/${task.id}`, send("PATCH", changes)))
      .then((r) => { if (sending.get(task.id) === sent) upsert(r.task); if (changes.status) load(); })   // else a later change shows already
      .catch(fail("That change"));
    sending.set(task.id, sent);
    void sent.finally(() => { if (sending.get(task.id) === sent) sending.delete(task.id); });
    return sent;
  };

  /**
   * Tasks from his words: Gemini splits them and reads days, times and projects (inside a list, the list wins).
   * Null when it didn't go through, so the words can go back in the box.
   */
  const addFromWords = async (text: string, projectId?: string | null): Promise<{ tasks: Task[]; understood: boolean } | null> => {
    try {
      const r = await call("/api/tasks/add", send("POST", { text, ...(projectId !== undefined && { project_id: projectId }) }));
      setTasks((prev) => [...r.tasks, ...prev]);
      setError(null);
      return r;
    } catch (e) {
      setError(`That didn't go through, so your words are back in the box. ${why(e)}`);
      return null;
    }
  };

  /** "Pick for today": up to 3, the same picks a debrief sets. */
  const setPick = (task: Task, on: boolean) => {
    if (on && !picks.includes(task.id) && picks.length >= 3) {
      setError("Today already has 3 picks. Unpick one first.");
      return Promise.resolve();
    }
    const before = picks;
    setPicks(on ? [...picks.filter((x) => x !== task.id), task.id] : picks.filter((x) => x !== task.id));
    return call("/api/tasks/picks", send("POST", { item_id: task.id, on }))
      .then((r) => setPicks(r.picks))
      .catch((e) => { setPicks(before); setError(why(e)); });
  };

  /** Gemini's first 2 or 3 steps for a task; throws when none came back. */
  const breakdown = async (task: Task): Promise<string[]> => (await call(`/api/tasks/${task.id}/breakdown`, { method: "POST" })).steps;

  /** "My order": siblings' ids in their new order. */
  const reorder = (ids: string[]) => {
    setTasks((prev) => prev.map((t) => (ids.includes(t.id) ? { ...t, position: ids.indexOf(t.id) + 1 } : t)));
    return call("/api/tasks/order", send("POST", { ids })).catch(fail("The new order"));
  };

  const createList = (name: string) =>
    call("/api/tasks/lists", send("POST", { name })).then((r) => { load(); return r.list as List; }).catch(fail("The list"));
  const renameList = (id: string, name: string) => {
    setLists((prev) => prev.map((l) => (l.id === id ? { ...l, name } : l)));
    return call(`/api/tasks/lists/${id}`, send("PATCH", { name })).catch(fail("The name"));
  };
  const hideList = (id: string) =>
    call(`/api/tasks/lists/${id}`, send("PATCH", { hide: true })).then(load).catch((e) => setError(why(e)));

  /** Start the timer on a task and go to it. */
  const startTimer = (task: Task) =>
    call("/api/time/start", send("POST", { item_id: task.id }))
      .then(() => { window.dispatchEvent(new Event("sakshi:timer")); router.push("/time"); })
      .catch((e) => setError(`The timer didn't start. ${why(e)}`));

  return {
    tasks, lists, picks, order, timer, loading, error, setError,
    create, update, addFromWords, setPick, breakdown, reorder, createList, renameList, hideList, startTimer,
  };
}
