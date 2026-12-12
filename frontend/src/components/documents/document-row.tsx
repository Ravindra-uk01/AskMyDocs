"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { ApiError, documentsApi, MAX_UPLOAD_MB, type DocumentSummary, type Version } from "@/lib/api";

const isBusy = (s: Version["status"]) => s === "QUEUED" || s === "PROCESSING";

function formatSize(bytes: number) {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function StatusBadge({ status }: { status: Version["status"] }) {
  const styles: Record<Version["status"], string> = {
    READY: "bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-950 dark:text-emerald-300",
    QUEUED: "bg-zinc-100 text-zinc-700 ring-zinc-500/20 dark:bg-zinc-800 dark:text-zinc-300",
    PROCESSING: "bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-950 dark:text-amber-300",
    FAILED: "bg-red-50 text-red-700 ring-red-600/20 dark:bg-red-950 dark:text-red-300",
    SUPERSEDED: "bg-zinc-100 text-zinc-500 ring-zinc-500/20 dark:bg-zinc-800 dark:text-zinc-400",
  };
  const labels: Record<Version["status"], string> = {
    READY: "Ready",
    QUEUED: "Queued",
    PROCESSING: "Indexing…",
    FAILED: "Failed",
    SUPERSEDED: "Replaced",
  };
  return (
    <span
      data-testid="status"
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${styles[status]}`}
    >
      {labels[status]}
    </span>
  );
}

export function DocumentRow({
  doc,
  onChanged,
  onDeleted,
}: {
  doc: DocumentSummary;
  /** Called after a change; receives the id of a newly uploaded version, if any. */
  onChanged: (newVersionId?: string) => void;
  onDeleted: (id: string) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<null | "uploading" | "deleting">(null);
  const [progress, setProgress] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const toast = useToast();

  const { currentVersion: current, latestVersion: latest } = doc;
  const updating = current && latest.id !== current.id && isBusy(latest.status);
  const failedUpdate = current && latest.id !== current.id && latest.status === "FAILED";

  async function uploadVersion(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      toast.show({ tone: "error", message: "New version not uploaded", details: [`${file.name}: Larger than ${MAX_UPLOAD_MB} MB.`] });
      if (fileInput.current) fileInput.current.value = "";
      return;
    }
    setBusy("uploading");
    setProgress(0);
    const id = toast.show({ tone: "loading", message: `Uploading new version of "${doc.title}"…` });
    try {
      const { document: updated } = await documentsApi.addVersion(doc.id, file, (f) => {
        setProgress(f);
        toast.update(id, { tone: "loading", message: `Uploading new version of "${doc.title}"… ${Math.round(f * 100)}%` });
      });
      setVersions(null);
      onChanged(updated.latestVersion.id);
      toast.update(id, {
        tone: "success",
        message: `New version uploaded (${file.name}). Answers switch to it once it's indexed.`,
      });
    } catch (err) {
      toast.update(id, {
        tone: "error",
        message: "New version not uploaded",
        details: [`${file.name}: ${err instanceof ApiError ? err.message : "Upload failed"}`],
      });
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function remove() {
    setBusy("deleting");
    try {
      await documentsApi.remove(doc.id);
      onDeleted(doc.id);
      toast.show({ tone: "success", message: `"${doc.title}" and everything derived from it was deleted.` });
    } catch (err) {
      toast.show({ tone: "error", message: `"${doc.title}" was not deleted`, details: [err instanceof ApiError ? err.message : "Delete failed"] });
      setBusy(null);
      setConfirmDelete(false);
    }
  }

  async function toggleVersions() {
    if (versions) return setVersions(null);
    try {
      setVersions((await documentsApi.get(doc.id)).document.versions);
    } catch (err) {
      toast.show({ tone: "error", message: "Could not load the version history", details: [err instanceof ApiError ? err.message : "Please try again."] });
    }
  }

  return (
    <li className="px-4 py-4 sm:px-6" data-testid="document-row" data-title={doc.title}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={documentsApi.fileUrl(doc.id)}
              target="_blank"
              rel="noopener noreferrer"
              className="truncate font-medium hover:underline"
              title="Open the PDF"
            >
              {doc.title}
            </a>
            <StatusBadge status={current && !isBusy(latest.status) && !failedUpdate ? current.status : latest.status} />
          </div>
          <p className="text-sm text-zinc-500" data-testid="version-info">
            {current
              ? `Version ${current.versionNo} · ${current.pageCount ?? "?"} page${current.pageCount === 1 ? "" : "s"} · ${formatSize(current.sizeBytes)}`
              : `Version ${latest.versionNo} · ${formatSize(latest.sizeBytes)}`}
          </p>
          {updating && (
            <p className="text-sm text-amber-700 dark:text-amber-400" data-testid="updating-note">
              Indexing version {latest.versionNo}
              {latest.fileName && latest.fileName !== doc.title ? ` (${latest.fileName})` : ""}. Answers use version{" "}
              {current.versionNo} until it&apos;s ready.
            </p>
          )}
          {latest.status === "FAILED" && latest.error && (
            <p className="text-sm text-red-600 dark:text-red-400" data-testid="failure">
              {failedUpdate
                ? `Version ${latest.versionNo}${latest.fileName && latest.fileName !== doc.title ? ` (${latest.fileName})` : ""} failed: ${latest.error} Answers still use version ${current!.versionNo}.`
                : latest.error}
            </p>
          )}
          {latest.status === "READY" && latest.error && (
            <p className="text-sm text-zinc-500">{latest.error}</p>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {busy === "uploading" ? (
            <span className="text-sm text-zinc-500">Uploading {Math.round(progress * 100)}%</span>
          ) : confirmDelete ? (
            <>
              <span className="text-sm text-zinc-600 dark:text-zinc-400">Delete permanently?</span>
              <Button variant="secondary" onClick={() => setConfirmDelete(false)} disabled={busy === "deleting"}>
                Cancel
              </Button>
              <Button
                className="bg-red-600 hover:bg-red-500"
                loading={busy === "deleting"}
                onClick={() => void remove()}
              >
                Delete
              </Button>
            </>
          ) : (
            <>
              <Button variant="ghost" onClick={() => void toggleVersions()}>
                {versions ? "Hide versions" : "Versions"}
              </Button>
              <Button variant="secondary" onClick={() => fileInput.current?.click()} disabled={!!busy}>
                New version
              </Button>
              <Button variant="ghost" onClick={() => setConfirmDelete(true)} disabled={!!busy}>
                Delete
              </Button>
            </>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf,.pdf"
            hidden
            data-testid="version-input"
            onChange={(e) => void uploadVersion(e.target.files?.[0])}
          />
        </div>
      </div>

      {versions && (
        <ol className="mt-3 space-y-1 border-l-2 border-zinc-200 pl-4 text-sm dark:border-zinc-800" data-testid="versions">
          {versions.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center gap-2">
              <span className="font-medium">v{v.versionNo}</span>
              {v.fileName && (
                <span className="max-w-[16rem] truncate" title={v.fileName} data-testid="version-file-name">
                  {v.fileName}
                </span>
              )}
              <StatusBadge status={v.status} />
              <span className="text-zinc-500">
                {new Date(v.createdAt).toLocaleString()}
                {v.id === current?.id && " · used for answers"}
              </span>
              {v.status !== "SUPERSEDED" && (
                <a
                  className="text-indigo-600 hover:underline dark:text-indigo-400"
                  href={documentsApi.fileUrl(doc.id, v.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  open
                </a>
              )}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}
