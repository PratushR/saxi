import { ModeTabs } from "@/components/mode-tabs";
import { SwipeTabs } from "@/components/swipe-tabs";

const TABS = [
  { href: "/time", label: "Timer" },
  { href: "/time/tasks", label: "Tasks" },
];

/** The Time mode (Quest in the bottom bar): the timer and the task list; swipe sideways between them. Where the time went is Saxi's Timeline. */
export default function TimeLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ModeTabs tabs={TABS} />
      <SwipeTabs hrefs={TABS.map((t) => t.href)}>{children}</SwipeTabs>
    </>
  );
}
