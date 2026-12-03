"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/admin/kartlar", label: "Kart tanımlama" },
  { href: "/admin/kartlar/test", label: "Canlı test" },
];

export default function NfcTabs() {
  const pathname = usePathname();
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            className={active ? "admin-btn-primary" : "admin-btn-secondary"}
            aria-current={active ? "page" : undefined}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
