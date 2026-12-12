"use client";

import { useRef, useState, type DragEvent } from "react";
import { useToast } from "@/components/ui/toast";
import { ApiError, documentsApi, MAX_UPLOAD_MB, type UploadResult } from "@/lib/api";

type FileError = { filename: string; message: string };

/** Client-side checks for instant feedback. The server checks everything again. */
function precheck(files: File[]): { ok: File[]; errors: FileError[] } {
  const ok: File[] = [];
  const errors: FileError[] = [];
  for (const f of files) {
    const isPdf = f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf");
    if (!isPdf) errors.push({ filename: f.name, message: "Only PDF files are supported." });
    else if (f.size > MAX_UPLOAD_MB * 1024 * 1024)
      errors.push({ filename: f.name, message: `Larger than ${MAX_UPLOAD_MB} MB.` });
    else ok.push(f);
  }
  return { ok, errors };
}

export function UploadDropzone({ onUploaded }: { onUploaded: (r: UploadResult) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const toast = useToast();

  const plural = (n: number) => `${n} file${n === 1 ? "" : "s"}`;
  const describe = (errors: FileError[]) => errors.map((e) => (e.filename ? `${e.filename}: ${e.message}` : e.message));

  async function handle(list: FileList | null) {
    if (!list?.length || progress !== null) return;
    const { ok, errors: local } = precheck(Array.from(list));
    if (!ok.length) {
      toast.show({ tone: "error", message: `${plural(local.length)} not uploaded`, details: describe(local) });
      return;
    }

    setProgress(0);
    const id = toast.show({ tone: "loading", message: `Uploading ${plural(ok.length)}…` });
    try {
      const result = await documentsApi.upload(ok, (f) => {
        setProgress(f);
        toast.update(id, { tone: "loading", message: `Uploading ${plural(ok.length)}… ${Math.round(f * 100)}%` });
      });
      toast.update(id, {
        tone: "success",
        message: `${plural(result.documents.length)} uploaded. Indexing runs in the background; you'll be told when each is ready.`,
      });
      const rejected = [...local, ...result.errors];
      if (rejected.length) {
        toast.show({ tone: "error", message: `${plural(rejected.length)} not uploaded`, details: describe(rejected) });
      }
      onUploaded(result);
    } catch (err) {
      const fromServer =
        err instanceof ApiError && err.files.length
          ? err.files
          : [{ filename: "", message: err instanceof Error ? err.message : "Upload failed" }];
      const rejected = [...local, ...fromServer];
      const perFile = rejected.some((e) => e.filename);
      toast.update(id, {
        tone: "error",
        message: perFile ? `${plural(rejected.length)} not uploaded` : "Upload failed",
        details: describe(rejected),
      });
    } finally {
      setProgress(null);
      if (input.current) input.current.value = "";
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    void handle(e.dataTransfer.files);
  };

  return (
    <div className="space-y-3">
      <div
        role="button"
        tabIndex={0}
        aria-label="Upload PDFs"
        data-testid="dropzone"
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={[
          "flex cursor-pointer flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl border-2 border-dashed px-6 py-5 text-center transition-colors",
          dragging
            ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40"
            : "border-zinc-300 bg-white hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950",
        ].join(" ")}
      >
        <p className="font-medium">{progress !== null ? "Uploading…" : "Drop PDFs here or click to choose"}</p>
        <p className="text-sm text-zinc-500">Up to 10 files at once, {MAX_UPLOAD_MB} MB each.</p>
        {progress !== null && (
          <div className="h-2 w-40 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div
              className="h-full bg-indigo-600 transition-[width]"
              style={{ width: `${Math.round(progress * 100)}%` }}
              role="progressbar"
              aria-valuenow={Math.round(progress * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            />
          </div>
        )}
        <input
          ref={input}
          type="file"
          accept="application/pdf,.pdf"
          multiple
          hidden
          data-testid="file-input"
          onChange={(e) => void handle(e.target.files)}
        />
      </div>
    </div>
  );
}
