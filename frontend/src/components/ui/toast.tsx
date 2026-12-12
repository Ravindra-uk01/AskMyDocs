"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

/**
 * loading: stays until updated (e.g. an upload in progress)
 * success / info: disappear after a few seconds
 * error: stays until closed, so the reason can't vanish before it's read
 */
export type ToastTone = "loading" | "success" | "info" | "error";
export type ToastInput = { message: string; tone?: ToastTone; details?: string[] };
type Toast = Required<Pick<ToastInput, "message" | "tone">> & { id: number; details: string[] };

type ToastApi = {
  show: (t: ToastInput) => number;
  update: (id: number, t: ToastInput) => void;
  dismiss: (id: number) => void;
};

const AUTO_DISMISS_MS = 4000;
const MAX_VISIBLE = 3;

const noop: ToastApi = { show: () => -1, update: () => {}, dismiss: () => {} };
const ToastContext = createContext<ToastApi>(noop);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);
  const show = useCallback((t: ToastInput) => {
    const id = nextId.current++;
    setToasts((ts) => [...ts.slice(-(MAX_VISIBLE - 1)), { id, message: t.message, tone: t.tone ?? "success", details: t.details ?? [] }]);
    return id;
  }, []);
  const update = useCallback((id: number, t: ToastInput) => {
    setToasts((ts) =>
      ts.map((x) => (x.id === id ? { ...x, message: t.message, tone: t.tone ?? x.tone, details: t.details ?? x.details } : x)),
    );
  }, []);
  const api = useMemo(() => ({ show, update, dismiss }), [show, update, dismiss]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        // Top right, just below the 3.5rem header; newest on top.
        className="pointer-events-none fixed inset-x-4 top-[4.25rem] z-50 flex flex-col-reverse items-end justify-end gap-2 sm:inset-x-auto sm:right-6"
        aria-live="polite"
        data-testid="toasts"
      >
        {toasts.map((t) => (
          <ToastItem key={t.id} toast={t} dismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

const toneStyles: Record<ToastTone, { box: string; dot: ReactNode }> = {
  loading: {
    box: "border-zinc-200 dark:border-zinc-800",
    dot: <span className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />,
  },
  success: { box: "border-emerald-200 dark:border-emerald-900", dot: <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-500" /> },
  info: { box: "border-zinc-200 dark:border-zinc-800", dot: <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-indigo-500" /> },
  error: { box: "border-red-200 dark:border-red-900", dot: <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500" /> },
};

function ToastItem({ toast, dismiss }: { toast: Toast; dismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const { id, tone } = toast;
  const autoDismiss = tone === "success" || tone === "info";

  useEffect(() => {
    if (!autoDismiss || paused) return;
    const timer = setTimeout(() => dismiss(id), AUTO_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [autoDismiss, paused, id, dismiss]);

  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`toast-in pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border bg-white px-4 py-3 text-sm text-zinc-800 shadow-lg dark:bg-zinc-900 dark:text-zinc-100 ${toneStyles[tone].box}`}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      data-testid="toast"
      data-tone={tone}
    >
      <span aria-hidden className="contents">
        {toneStyles[tone].dot}
      </span>
      <div className="min-w-0 flex-1">
        <p className={tone === "error" ? "font-medium text-red-700 dark:text-red-300" : undefined}>{toast.message}</p>
        {toast.details.length > 0 && (
          <ul className="mt-1 max-h-28 space-y-0.5 overflow-y-auto text-zinc-600 dark:text-zinc-400">
            {toast.details.map((d, i) => (
              <li key={i}>{d}</li>
            ))}
          </ul>
        )}
      </div>
      {tone !== "loading" && (
        <button
          onClick={() => dismiss(id)}
          className="-mr-1 rounded px-1 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
          aria-label="Dismiss"
        >
          ✕
        </button>
      )}
    </div>
  );
}

export const useToast = () => useContext(ToastContext);
