"use client";

import { useRef, useState, type DragEvent } from "react";
import { Alert } from "@/components/ui";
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
  const [errors, setErrors] = useState<FileError[]>([]);
  const [message, setMessage] = useState<string | null>(null);

  async function handle(list: FileList | null) {
    if (!list?.length || progress !== null) return;
    const { ok, errors: local } = precheck(Array.from(list));
    setErrors(local);
    setMessage(null);
    if (!ok.length) return;

    setProgress(0);
    try {
      const result = await documentsApi.upload(ok, setProgress);
      setErrors([...local, ...result.errors]);
      setMessage(
        `${result.documents.length} file${result.documents.length === 1 ? "" : "s"} uploaded. Indexing runs in the background.`,
      );
      onUploaded(result);
    } catch (err) {
      const fromServer =
        err instanceof ApiError && err.files.length
          ? err.files
          : [{ filename: "", message: err instanceof Error ? err.message : "Upload failed" }];
      setErrors([...local, ...fromServer]);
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
          "flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors",
          dragging
            ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-950/40"
            : "border-zinc-300 bg-white hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950",
        ].join(" ")}
      >
        <p className="font-medium">{progress !== null ? "Uploading…" : "Drop PDFs here or click to choose"}</p>
        <p className="mt-1 text-sm text-zinc-500">Up to 10 files at once, {MAX_UPLOAD_MB} MB each.</p>
        {progress !== null && (
          <div className="mt-4 h-2 w-full max-w-xs overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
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

      {message && <Alert tone="info">{message}</Alert>}
      {errors.length > 0 && (
        <Alert>
          <ul className="space-y-1">
            {errors.map((e, i) => (
              <li key={i}>
                {e.filename && <span className="font-medium">{e.filename}: </span>}
                {e.message}
              </li>
            ))}
          </ul>
        </Alert>
      )}
    </div>
  );
}
