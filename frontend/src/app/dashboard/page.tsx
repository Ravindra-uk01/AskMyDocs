"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { DocumentRow } from "@/components/documents/document-row";
import { UploadDropzone } from "@/components/documents/upload-dropzone";
import { Alert, Card } from "@/components/ui";
import { documentsApi, type DocumentSummary } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

const POLL_MS = 2000;

export default function DashboardPage() {
  const { user } = useAuth();
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setDocs((await documentsApi.list()).documents);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load documents");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    documentsApi
      .list()
      .then(({ documents }) => !cancelled && setDocs(documents))
      .catch((err: Error) => !cancelled && setLoadError(err.message));
    return () => {
      cancelled = true;
    };
  }, []);

  // Poll only while something is being indexed.
  const indexing = docs?.some((d) => d.latestVersion.status === "QUEUED" || d.latestVersion.status === "PROCESSING");
  useEffect(() => {
    if (!indexing) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [indexing, refresh]);

  const ready = docs?.filter((d) => d.currentVersion).length ?? 0;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{user ? `Hi ${user.name.split(" ")[0]}` : "Your workspace"}</h1>
        <p className="mt-1 text-zinc-600 dark:text-zinc-400">
          Upload documents, then ask questions. Every answer shows the document and page it came from.
        </p>
      </div>

      <UploadDropzone onUploaded={() => void refresh()} />

      <section className="space-y-3">
        <div className="flex items-baseline justify-between">
          <h2 className="font-medium">Your documents</h2>
          {docs && docs.length > 0 && (
            <span className="text-sm text-zinc-500" data-testid="doc-count">
              {ready} of {docs.length} ready
            </span>
          )}
        </div>

        {loadError && <Alert>{loadError}</Alert>}
        {!docs && !loadError && <p className="text-sm text-zinc-500">Loading…</p>}
        {docs?.length === 0 && (
          <Card>
            <p className="text-sm text-zinc-500" data-testid="empty-state">
              No documents yet. Upload a PDF to get started. Only you can see your documents.
            </p>
          </Card>
        )}
        {docs && docs.length > 0 && (
          <ul className="divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950">
            {docs.map((d) => (
              <DocumentRow
                key={d.id}
                doc={d}
                onChanged={() => void refresh()}
                onDeleted={(id) => setDocs((cur) => cur?.filter((x) => x.id !== id) ?? null)}
              />
            ))}
          </ul>
        )}
      </section>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-medium">Ask your documents</h2>
            <p className="mt-1 text-sm text-zinc-500">
              Answers cite the document and page, and say so when the answer isn&apos;t in your documents.
            </p>
          </div>
          <Link
            href="/dashboard/chat"
            className="inline-flex h-10 items-center rounded-md bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-500"
          >
            Open chat
          </Link>
        </div>
      </Card>
    </div>
  );
}
