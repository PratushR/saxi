"use client";

// The project picker wherever a project is chosen (a session, a task): his projects, then "New project…" and
// "Edit projects…", where he adds, renames, merges, archives and deletes them (/api/projects, lib/projects.ts).
import { useEffect, useState } from "react";
import { ArrowLeftIcon, ChevronRightIcon } from "lucide-react";
import { Sheet, SheetTitle } from "@/components/sheet";
import { cn } from "@/lib/utils";

type Project = { id: string; name: string; status: string; open?: number };
const NEW = "__new";
const EDIT = "__edit";

async function call(url: string, init?: RequestInit) {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error ?? `The server answered ${res.status}`);
  return json;
}
const send = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Every screen that holds a list of projects listens for this and loads it again (use-sessions, use-tasks). */
export const PROJECTS_CHANGED = "saxi:projects";
const changed = () => window.dispatchEvent(new Event(PROJECTS_CHANGED));

export function ProjectSelect({ value, projects, onChange, none = "No project", className }: {
  value: string | null; projects: Project[]; onChange: (id: string | null) => void; none?: string; className?: string;
}) {
  const [sheet, setSheet] = useState<"new" | "edit" | null>(null);
  const shown = projects.filter((p) => p.status === "active" || p.id === value);
  return (
    <>
      <select value={value ?? ""} className={className} onChange={(e) => {
        const v = e.target.value;
        if (v === NEW || v === EDIT) setSheet(v === NEW ? "new" : "edit");
        else onChange(v || null);
      }}>
        <option value="">{none}</option>
        {shown.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        <option disabled>──────────</option>
        <option value={NEW}>New project…</option>
        <option value={EDIT}>Edit projects…</option>
      </select>
      {sheet === "new" && <NewProjectSheet onClose={() => setSheet(null)} onMade={(id) => { setSheet(null); onChange(id); }} />}
      {sheet === "edit" && <ProjectsSheet onClose={() => setSheet(null)} />}
    </>
  );
}

const input = "h-11 min-w-0 flex-1 rounded-xl border bg-background px-3 text-base outline-none focus:border-foreground/40";

function NewProjectSheet({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (!name.trim()) return;
    try {
      const r = await call("/api/projects", send("POST", { name: name.trim() }));
      changed();
      onMade(r.project.id);
    } catch (e) { setError(why(e)); }
  };
  return (
    <Sheet label="New project" onClose={onClose}>
      <SheetTitle>New project</SheetTitle>
      <form className="flex gap-2 px-3 pb-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Name" aria-label="Project name" className={input} />
        <button type="submit" disabled={!name.trim()} className="h-11 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">Add</button>
      </form>
      {error && <p role="alert" className="px-3 pb-2 text-sm text-muted-foreground">{error}</p>}
    </Sheet>
  );
}

function ProjectsSheet({ onClose }: { onClose: () => void }) {
  return (
    <Sheet label="Projects" onClose={onClose}>
      <ProjectsManager />
    </Sheet>
  );
}

/**
 * Edit projects (in a picker's sheet, and Saxi → More → Projects): the list (open ones, then archived), and one
 * project at a time: rename, merge into another, archive (old tasks and time keep it; pickers stop offering it) or
 * bring back, and delete a wrong label (what carried it stays, unlabelled).
 */
export function ProjectsManager({ page }: { page?: boolean }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const load = () => call("/api/projects").then((r) => setProjects(r.projects)).catch((e) => setError(why(e)));
  useEffect(() => { void load(); }, []);
  const act = async (run: () => Promise<unknown>, after?: () => void) => {
    setError(null);
    try {
      await run();
      changed();
      after?.();
      await load();
    } catch (e) { setError(why(e)); }
  };

  const current = projects?.find((p) => p.id === openId) ?? null;
  const active = (projects ?? []).filter((p) => p.status === "active");
  const archived = (projects ?? []).filter((p) => p.status !== "active");
  const row = "flex min-h-12 w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] hover:bg-muted";
  const action = "h-11 rounded-xl bg-muted text-sm font-medium";

  if (current) return (
    <div className="flex flex-col gap-4 px-3 pb-2">
      <button type="button" onClick={() => { setOpenId(null); setError(null); }} className="-ml-1 flex items-center gap-2 self-start text-sm text-muted-foreground">
        <ArrowLeftIcon className="size-4" />All projects
      </button>
      <form key={current.id} className="flex gap-2" onSubmit={(e) => {
        e.preventDefault();
        const name = String(new FormData(e.currentTarget).get("name") ?? "").trim();
        if (name && name !== current.name) void act(() => call(`/api/projects/${current.id}`, send("PATCH", { name })));
      }}>
        <input name="name" defaultValue={current.name} maxLength={60} aria-label="Name" className={input} />
        <button type="submit" className="h-11 rounded-xl bg-muted px-4 text-sm font-medium">Rename</button>
      </form>
      <label className="flex flex-col gap-1.5">
        <span className="text-sm text-muted-foreground">Merge into another project</span>
        <select value="" className="h-11 rounded-xl border bg-background px-3 text-base" onChange={(e) => {
          const into = active.find((p) => p.id === e.target.value);
          if (into && confirm(`Move everything in “${current.name}” into “${into.name}”? “${current.name}” then goes.`)) {
            void act(() => call(`/api/projects/${current.id}/merge`, send("POST", { into: into.id })), () => setOpenId(null));
          }
        }}>
          <option value="">Pick one…</option>
          {active.filter((p) => p.id !== current.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </label>
      <button type="button" className={action}
        onClick={() => void act(() => call(`/api/projects/${current.id}`, send("PATCH", { status: current.status === "active" ? "done" : "active" })))}>
        {current.status === "active" ? "Archive" : "Bring back"}
      </button>
      <button type="button" className={action} onClick={() => {
        if (confirm(`Delete “${current.name}”? Tasks and time that carry it stay, without a project.`)) {
          void act(() => call(`/api/projects/${current.id}`, { method: "DELETE" }), () => setOpenId(null));
        }
      }}>
        Delete
      </button>
      {error && <p role="alert" className="text-sm text-muted-foreground">{error}</p>}
    </div>
  );

  return (
    <>
      {!page && <SheetTitle>Projects</SheetTitle>}
      <form className="flex gap-2 px-3 pb-2" onSubmit={(e) => {
        e.preventDefault();
        const name = adding.trim();
        if (name) void act(() => call("/api/projects", send("POST", { name })), () => setAdding(""));
      }}>
        <input value={adding} onChange={(e) => setAdding(e.target.value)} maxLength={60} placeholder="New project" aria-label="New project" className={input} />
        <button type="submit" disabled={!adding.trim()} className="h-11 rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50">Add</button>
      </form>
      {error && <p role="alert" className="px-3 pb-2 text-sm text-muted-foreground">{error}</p>}
      {projects === null && <p className="px-3 py-2 text-sm text-muted-foreground">Loading…</p>}
      {[...active, ...archived].map((p, i) => (
        <div key={p.id}>
          {i === active.length && <h3 className="px-3 pt-3 pb-1 text-sm text-muted-foreground">Archived</h3>}
          <button type="button" onClick={() => setOpenId(p.id)} className={cn(row, p.status !== "active" && "text-muted-foreground")}>
            <span className="min-w-0 flex-1 truncate">{p.name}</span>
            <ChevronRightIcon className="size-4 text-muted-foreground" />
          </button>
        </div>
      ))}
    </>
  );
}
