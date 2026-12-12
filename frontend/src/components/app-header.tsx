"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";

export function AppHeader() {
  const { user, logout } = useAuth();
  const pathname = usePathname();
  const nav = [
    { href: "/dashboard", label: "Documents" },
    { href: "/dashboard/chat", label: "Chat" },
  ];
  const [leaving, setLeaving] = useState(false);

  return (
    <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <div className="flex items-center gap-6">
          <Link href="/dashboard" className="font-semibold tracking-tight">
            AskMyDocs
          </Link>
          <nav className="flex gap-1 text-sm">
            {nav.map((n) => (
              <Link
                key={n.href}
                href={n.href}
                aria-current={pathname === n.href ? "page" : undefined}
                className={[
                  "rounded-md px-3 py-1.5",
                  pathname === n.href
                    ? "bg-zinc-100 font-medium dark:bg-zinc-800"
                    : "text-zinc-600 hover:bg-zinc-50 dark:text-zinc-400 dark:hover:bg-zinc-900",
                ].join(" ")}
              >
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="flex items-center gap-3">
          {user ? (
            <span className="hidden text-sm text-zinc-600 sm:inline dark:text-zinc-400" data-testid="current-user">
              {user.name} · {user.email}
            </span>
          ) : (
            <span className="hidden h-4 w-48 animate-pulse rounded bg-zinc-100 sm:inline-block dark:bg-zinc-800" aria-hidden />
          )}
          <Button
            variant="secondary"
            loading={leaving}
            onClick={async () => {
              setLeaving(true);
              try {
                await logout();
              } finally {
                // The dashboard stays mounted (hidden) after logout, so reset or the spinner comes back on next login.
                setLeaving(false);
              }
            }}
          >
            Log out
          </Button>
        </div>
      </div>
    </header>
  );
}
