import { ModeTabs } from "@/components/mode-tabs";
import { SwipeTabs } from "@/components/swipe-tabs";

// Each tab answers one question: what's on your mind (Witness, the mic), what did I do (today's tasks and meetings are in Quest → Tasks); More holds the rest (projects,
// what's coming, the log, what's going stale, the weekly review, Settings). Swipe sideways between them, as in Quest.
const TABS = [
  { href: "/capture", label: "Witness" },     // the address stays /capture: shortcuts and reminders open it
  { href: "/timeline", label: "Timeline" },
  { href: "/more", label: "More" },
];

/** The Saxi mode: capture, review, the dashboard, the weekly review and Settings share these top tabs. The (sakshi) group leaves URLs unchanged. */
export default function SakshiLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <ModeTabs tabs={TABS} />
      <SwipeTabs hrefs={TABS.map((t) => t.href)}>{children}</SwipeTabs>
    </>
  );
}
