"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Health = { status: string; db: string; pgvector: string };

export default function Home() {
  const [health, setHealth] = useState<Health | null>(null);
  const [down, setDown] = useState(false);

  useEffect(() => {
    api<Health>("/api/health")
      .then(setHealth)
      .catch(() => setDown(true));
  }, []);

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-8 px-6 py-16">
      <div>
        <h1 className="text-4xl font-semibold tracking-tight">AskMyDocs</h1>
        <p className="mt-3 text-lg text-zinc-600 dark:text-zinc-400">
          Upload your PDFs and ask questions in plain language. Every answer shows the document and page
          it came from, and says so when the answer isn&apos;t in your documents.
        </p>
      </div>

      <div className="flex gap-3">
        <Link
          href="/signup"
          className="inline-flex h-10 items-center rounded-md bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-500"
        >
          Get started
        </Link>
        <Link
          href="/login"
          className="inline-flex h-10 items-center rounded-md border border-zinc-300 px-4 text-sm font-medium hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
        >
          Log in
        </Link>
      </div>

      <p className="text-xs text-zinc-500" data-testid="system-status">
        {down && "System status: API unreachable"}
        {!down && !health && "System status: checking…"}
        {health && `System status: API ${health.status} · database ${health.db} · pgvector ${health.pgvector}`}
      </p>
    </main>
  );
}
