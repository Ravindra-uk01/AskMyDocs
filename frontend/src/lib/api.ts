/**
 * Fetch wrapper for the Express API.
 * Requests go to same-origin /api/*, which next.config.ts proxies to Express,
 * so the httpOnly session cookie is sent automatically.
 */
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly fieldErrors: Record<string, string> = {},
    /** Per-file reasons when an upload batch is rejected. */
    public readonly files: { filename: string; message: string }[] = [],
  ) {
    super(message);
  }
}

type ZodIssue = { path: (string | number)[]; message: string };

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      credentials: "same-origin",
      headers: isForm ? init.headers : { "Content-Type": "application/json", ...init.headers },
    });
  } catch {
    throw new ApiError(0, "NETWORK", "Can't reach the server. Check your connection and try again.");
  }

  const body = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = body?.error;
    const fieldErrors: Record<string, string> = {};
    for (const issue of (err?.details ?? []) as ZodIssue[]) {
      const field = String(issue.path?.[0] ?? "");
      if (field && !fieldErrors[field]) fieldErrors[field] = issue.message;
    }
    // The proxy returns a non-JSON 5xx when Express is down.
    const fallback = res.status >= 500 ? "The server is unavailable. Try again shortly." : `Request failed (${res.status})`;
    throw new ApiError(res.status, err?.code ?? "ERROR", err?.message ?? fallback, fieldErrors);
  }
  return body as T;
}

export type User = { id: string; name: string; email: string; createdAt: string };

export const authApi = {
  signup: (data: { name: string; email: string; password: string }) =>
    api<{ user: User }>("/api/auth/signup", { method: "POST", body: JSON.stringify(data) }),
  login: (data: { email: string; password: string }) =>
    api<{ user: User }>("/api/auth/login", { method: "POST", body: JSON.stringify(data) }),
  logout: () => api<null>("/api/auth/logout", { method: "POST" }),
  me: () => api<{ user: User }>("/api/auth/me"),
};

// ---------- Documents ----------

export type VersionStatus = "QUEUED" | "PROCESSING" | "READY" | "FAILED" | "SUPERSEDED";

export type Version = {
  id: string;
  versionNo: number;
  fileName: string | null;
  status: VersionStatus;
  error: string | null;
  pageCount: number | null;
  sizeBytes: number;
  createdAt: string;
  processedAt: string | null;
};

export type DocumentSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  currentVersion: Version | null;
  latestVersion: Version;
};

export type DocumentDetail = DocumentSummary & { versions: Version[] };
export type UploadResult = { documents: DocumentSummary[]; errors: { filename: string; message: string }[] };

export const MAX_UPLOAD_MB = 20;

/**
 * Upload with progress (fetch can't report upload progress, XMLHttpRequest can).
 * Resolves with the parsed JSON body, rejects with ApiError like api().
 */
export function uploadWithProgress<T>(
  path: string,
  form: FormData,
  onProgress?: (fraction: number) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(0, "NETWORK", "Upload failed. Check your connection and try again."));
    xhr.onload = () => {
      let body: {
        error?: { code?: string; message?: string; files?: { filename: string; message: string }[] };
      } | null = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* non-JSON (e.g. proxy error page) */
      }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as T);
      const fallback =
        xhr.status === 413 ? `Files must be ${MAX_UPLOAD_MB} MB or smaller.` : `Upload failed (${xhr.status})`;
      reject(
        new ApiError(xhr.status, body?.error?.code ?? "ERROR", body?.error?.message ?? fallback, {}, body?.error?.files),
      );
    };
    xhr.send(form);
  });
}

export const documentsApi = {
  list: () => api<{ documents: DocumentSummary[] }>("/api/documents"),
  get: (id: string) => api<{ document: DocumentDetail }>(`/api/documents/${id}`),
  upload: (files: File[], onProgress?: (f: number) => void) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f));
    return uploadWithProgress<UploadResult>("/api/documents", form, onProgress);
  },
  addVersion: (id: string, file: File, onProgress?: (f: number) => void) => {
    const form = new FormData();
    form.append("file", file);
    return uploadWithProgress<{ document: DocumentDetail }>(`/api/documents/${id}/versions`, form, onProgress);
  },
  remove: (id: string) => api<null>(`/api/documents/${id}`, { method: "DELETE" }),
  fileUrl: (id: string, versionId?: string) =>
    `/api/documents/${id}/file${versionId ? `?version=${versionId}` : ""}`,
};

// ---------- Chat ----------

export type Source = {
  n: number;
  documentId: string;
  versionId: string;
  documentTitle: string;
  pageNumber: number;
  chunkId: string;
  quote: string;
};

export type ChatMessage = {
  id: string;
  role: "USER" | "ASSISTANT";
  content: string;
  sources: Source[];
  redacted: boolean;
  createdAt: string;
  refused?: boolean;
};

export type ConversationSummary = { id: string; title: string; createdAt: string; updatedAt: string };

export type AskResponse = {
  conversationId: string;
  conversationTitle: string;
  message: ChatMessage;
  searchedFor?: string;
};

export const chatApi = {
  ask: (body: { question: string; conversationId?: string; documentIds?: string[] }) =>
    api<AskResponse>("/api/chat", { method: "POST", body: JSON.stringify(body) }),
  list: () => api<{ conversations: ConversationSummary[] }>("/api/conversations"),
  get: (id: string) =>
    api<{ conversation: { id: string; title: string }; messages: ChatMessage[] }>(`/api/conversations/${id}`),
  remove: (id: string) => api<null>(`/api/conversations/${id}`, { method: "DELETE" }),
};
