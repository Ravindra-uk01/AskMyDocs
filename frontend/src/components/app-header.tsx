"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui";
import { useAuth } from "@/lib/auth-context";

export function AppHeader() {
  const { user, logout } = useAuth();
  const [leaving, setLeaving] = useState(false);

  return (
    <header className="border-b border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4">
        <Link href="/dashboard" className="font-semibold tracking-tight">
          AskMyDocs
        </Link>
        <div className="flex items-center gap-3">
          <span className="hidden text-sm text-zinc-600 sm:inline dark:text-zinc-400" data-testid="current-user">
            {user.name} · {user.email}
          </span>
          <Button
            variant="secondary"
            loading={leaving}
            onClick={async () => {
              setLeaving(true);
              await logout();
            }}
          >
            Log out
          </Button>
        </div>
      </div>
    </header>
  );
}
