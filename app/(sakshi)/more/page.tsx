import Link from "next/link";
import { CalendarDaysIcon, ChevronRightIcon, FolderKanbanIcon, HourglassIcon, ListIcon, NotebookTextIcon, PlayIcon, SettingsIcon } from "lucide-react";

const ROWS = [
  { href: "/more/projects", icon: FolderKanbanIcon, label: "Projects" },
  { href: "/upcoming", icon: CalendarDaysIcon, label: "Upcoming" },
  { href: "/more/log", icon: ListIcon, label: "Log" },
  { href: "/projects", icon: HourglassIcon, label: "What's going stale" },
  { href: "/review/week", icon: NotebookTextIcon, label: "Weekly review" },
  { href: "/review/month", icon: NotebookTextIcon, label: "Monthly review" },
  { href: "/more/cheatcodes", icon: PlayIcon, label: "Cheatcodes" },
  { href: "/settings", icon: SettingsIcon, label: "Settings" },
];

/** More: what Saxi's main tabs leave out. Projects is where he adds, renames, merges, archives and deletes them. */
export default function MorePage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col px-2 pt-3 pb-8">
      <h1 className="px-2 pb-2 text-2xl font-semibold tracking-tight">More</h1>
      {ROWS.map(({ href, icon: Icon, label }) => (
        <Link key={href} href={href} className="flex min-h-12 items-center gap-4 rounded-xl px-3 text-[15px] hover:bg-muted">
          <Icon className="size-5 text-muted-foreground" />
          <span className="flex-1">{label}</span>
          <ChevronRightIcon className="size-4 text-muted-foreground" />
        </Link>
      ))}
    </main>
  );
}
