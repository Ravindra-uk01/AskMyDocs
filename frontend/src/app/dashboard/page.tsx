"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { DocumentRow } from "@/components/documents/document-row";
import { UploadDropzone } from "@/components/documents/upload-dropzone";
import { Alert, Card } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { documentsApi, type DocumentSummary, type VersionStatus } from "@/lib/api";
import { useAuth } from "@/lib/auth-context";

const POLL_MS = 2000;

export default function DashboardPage() {
  const { user } = useAuth();
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const toast = useToast();
  // Last seen status of each upload, so a change (indexing → ready / failed) can be announced once.
  const seen = useRef(new Map<string, VersionStatus>());

  const announce = useCallback(
    (documents: DocumentSummary[]) => {
      for (const d of documents) {
        const v = d.latestVersion;
        const before = seen.current.get(v.id);
        seen.current.set(v.id, v.status);
        if (before !== "QUEUED" && before !== "PROCESSING") continue; // only announce what we saw indexing
        const name = v.fileName ?? d.title;
        if (v.status === "READY") {
          toast.show({
            tone: "success",
            message:
              v.versionNo > 1
                ? `Version ${v.versionNo} of "${name}" is ready. Answers now use it.`
                : `"${name}" is ready. You can ask questions about it.`,
          });
        } else if (v.status === "FAILED") {
          toast.show({ tone: "error", message: `"${name}" couldn't be indexed`, details: v.error ? [v.error] : [] });
        }
      }
    },
    [toast],
  );

  const refresh = useCallback(async () => {
    try {
      const { documents } = await documentsApi.list();
      announce(documents);
      setDocs(documents);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load documents");
    }
  }, [announce]);

  useEffect(() => {
    let cancelled = false;
    documentsApi
      .list()
      .then(({ documents }) => {
        if (cancelled) return;
        for (const d of documents) seen.current.set(d.latestVersion.id, d.latestVersion.status); // no pop-ups for the past
        setDocs(documents);
      })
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
    // Fixed height = viewport minus header (3.5rem) and page padding (4rem): the page never scrolls,
    // only the document list does.
    <div className="flex h-[calc(100dvh-7.5rem)] min-h-[30rem] flex-col gap-5" data-testid="documents-page">
      <div className="flex shrink-0 flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{user ? `Hi ${user.name.split(" ")[0]}` : "Your workspace"}</h1>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Upload documents, then ask questions. Every answer shows the document and page it came from.
          </p>
        </div>
        <Link
          href="/dashboard/chat"
          className="inline-flex h-10 items-center rounded-md bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-500"
        >
          Open chat
        </Link>
      </div>

      <div className="shrink-0">
        <UploadDropzone
          onUploaded={async (result) => {
            for (const d of result.documents) seen.current.set(d.latestVersion.id, "QUEUED");
            await refresh();
            list.current?.scrollTo({ top: 0, behavior: "smooth" }); // new uploads are listed first
          }}
        />
      </div>

      <section className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="flex shrink-0 items-baseline justify-between">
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
          // Takes only the height it needs, and shrinks (scrolling inside) when there are more rows than fit.
          <ul
            ref={list}
            className="min-h-0 divide-y divide-zinc-200 overflow-y-auto overscroll-contain rounded-xl border border-zinc-200 bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950"
            data-testid="document-list"
          >
            {docs.map((d) => (
              <DocumentRow
                key={d.id}
                doc={d}
                onChanged={(newVersionId) => {
                  if (newVersionId) seen.current.set(newVersionId, "QUEUED");
                  void refresh();
                }}
                onDeleted={(id) => setDocs((cur) => cur?.filter((x) => x.id !== id) ?? null)}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
