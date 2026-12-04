"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { CornerMark, NavPending } from "@/components/corner-mark";
import { cn, tabOf } from "@/lib/utils";

/**
 * Tabs at the top of one mode, e.g. Saxi: Witness · Timeline · More. The longest matching href wins
 * (/time vs /time/reports). On a narrow phone the row scrolls sideways. At the right end, the small mark turns while a
 * screen takes longer than 0.3 s to load.
 */
export function ModeTabs({ tabs }: { tabs: { href: string; label: string }[] }) {
  const path = usePathname();
  const current = tabOf(path, tabs.map((t) => t.href));
  return (
    <nav className="mx-auto flex w-full max-w-md gap-1 overflow-x-auto px-4 pt-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {tabs.map(({ href, label }) => {
        const active = href === current;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "shrink-0 rounded-full px-3 py-1.5 text-sm",
              active ? "bg-muted font-medium text-foreground" : "text-muted-foreground",
            )}
          >
            <NavPending />
            {label}
          </Link>
        );
      })}
      <CornerMark />
    </nav>
  );
}
