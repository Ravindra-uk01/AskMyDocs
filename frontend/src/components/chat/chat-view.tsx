"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Alert, Button } from "@/components/ui";
import {
  ApiError,
  chatApi,
  documentsApi,
  type ChatMessage,
  type ConversationSummary,
  type DocumentSummary,
} from "@/lib/api";
import { MessageView, type CurrentVersions } from "./message-view";

export function ChatView() {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [selected, setSelected] = useState<string[]>([]); // empty = all documents
  const [showFilter, setShowFilter] = useState(false);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([chatApi.list(), documentsApi.list()])
      .then(([c, d]) => {
        if (cancelled) return;
        setConversations(c.conversations);
        setDocs(d.documents);
      })
      .catch((err: Error) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const el = scroller.current;
    el?.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [messages, pending]);

  const readyDocs = useMemo(() => docs?.filter((d) => d.currentVersion) ?? [], [docs]);
  const current: CurrentVersions = useMemo(
    () => new Map((docs ?? []).map((d) => [d.id, d.currentVersion?.id ?? null])),
    [docs],
  );

  async function openConversation(id: string) {
    setError(null);
    setActiveId(id);
    try {
      setMessages((await chatApi.get(id)).messages);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open the conversation");
    }
  }

  function newChat() {
    setActiveId(null);
    setMessages([]);
    setError(null);
  }

  async function removeConversation(id: string) {
    try {
      await chatApi.remove(id);
      setConversations((cs) => cs.filter((c) => c.id !== id));
      if (activeId === id) newChat();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete the conversation");
    }
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const q = question.trim();
    if (!q || pending) return;
    setError(null);
    setPending(true);
    const optimistic: ChatMessage = {
      id: `local-${Date.now()}`,
      role: "USER",
      content: q,
      sources: [],
      redacted: false,
      createdAt: new Date().toISOString(),
    };
    setMessages((m) => [...m, optimistic]);
    setQuestion("");
    try {
      const res = await chatApi.ask({
        question: q,
        conversationId: activeId ?? undefined,
        documentIds: selected.length ? selected : undefined,
      });
      setMessages((m) => [...m, res.message]);
      if (!activeId) {
        setActiveId(res.conversationId);
        setConversations((cs) => [
          { id: res.conversationId, title: res.conversationTitle, createdAt: res.message.createdAt, updatedAt: res.message.createdAt },
          ...cs,
        ]);
      }
    } catch (err) {
      // Put the question back so the user can retry without retyping.
      setMessages((m) => m.filter((x) => x.id !== optimistic.id));
      setQuestion(q);
      setError(err instanceof ApiError ? err.message : "Something went wrong. Please try again.");
    } finally {
      setPending(false);
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  const scopeLabel = selected.length
    ? `${selected.length} selected document${selected.length === 1 ? "" : "s"}`
    : `All documents (${readyDocs.length})`;

  return (
    // Fixed height = viewport minus header (3.5rem) and page padding (4rem): only the message list scrolls.
    <div
      className="grid h-[calc(100dvh-7.5rem)] min-h-[24rem] grid-rows-[auto_minmax(0,1fr)] gap-4 md:grid-cols-[240px_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)] md:gap-6"
      data-testid="chat-layout"
    >
      <aside className="flex min-h-0 flex-col gap-3 max-md:max-h-40">
        <Button variant="secondary" className="w-full" onClick={newChat}>
          New chat
        </Button>
        <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto" data-testid="conversation-list">
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center gap-1">
              <button
                onClick={() => void openConversation(c.id)}
                className={[
                  "min-w-0 flex-1 truncate rounded-md px-3 py-2 text-left text-sm",
                  c.id === activeId
                    ? "bg-zinc-200 font-medium dark:bg-zinc-800"
                    : "hover:bg-zinc-100 dark:hover:bg-zinc-900",
                ].join(" ")}
                title={c.title}
              >
                {c.title}
              </button>
              <button
                onClick={() => void removeConversation(c.id)}
                className="rounded px-2 py-1 text-xs text-zinc-400 opacity-0 hover:text-red-600 group-hover:opacity-100 focus:opacity-100"
                aria-label={`Delete conversation ${c.title}`}
              >
                ✕
              </button>
            </li>
          ))}
          {conversations.length === 0 && <li className="px-3 text-sm text-zinc-500">No conversations yet.</li>}
        </ul>
      </aside>

      <section className="flex min-h-0 flex-col rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
        <div
          ref={scroller}
          className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 sm:p-6"
          data-testid="messages"
        >
          {docs && readyDocs.length === 0 && (
            <Alert tone="info">
              No documents are ready yet.{" "}
              <Link href="/dashboard" className="font-medium underline">
                Upload a PDF
              </Link>{" "}
              to start asking questions.
            </Alert>
          )}
          {messages.length === 0 && readyDocs.length > 0 && (
            <div className=" text-center text-zinc-500">
              <p className="font-medium text-zinc-700 dark:text-zinc-300">Ask a question about your documents</p>
              <p className="mt-1 text-sm">
                Answers cite the document and page. If the answer isn&apos;t in your documents, you&apos;ll be told so.
              </p>
            </div>
          )}
          {messages.map((m) => (
            <MessageView key={m.id} message={m} current={current} />
          ))}
          {pending && (
            <p className="text-sm text-zinc-500" aria-live="polite" data-testid="pending">
              Searching your documents…
            </p>
          )}
        </div>

        <form onSubmit={send} className="shrink-0 space-y-2 border-t border-zinc-200 p-3 dark:border-zinc-800" data-testid="composer">
          {error && <Alert>{error}</Alert>}
          <div className="flex items-center gap-2 text-xs text-zinc-500">
            <span>Searching:</span>
            <button
              type="button"
              className="rounded border border-zinc-300 px-2 py-0.5 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
              onClick={() => setShowFilter((s) => !s)}
              data-testid="scope"
            >
              {scopeLabel}
            </button>
          </div>
          {showFilter && (
            <div className="flex flex-wrap gap-2" data-testid="doc-filter">
              {readyDocs.map((d) => {
                const on = selected.includes(d.id);
                return (
                  <label
                    key={d.id}
                    className={[
                      "flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs",
                      on
                        ? "border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
                        : "border-zinc-300 dark:border-zinc-700",
                    ].join(" ")}
                  >
                    <input
                      type="checkbox"
                      className="sr-only"
                      checked={on}
                      onChange={() => setSelected((s) => (on ? s.filter((x) => x !== d.id) : [...s, d.id]))}
                    />
                    {d.title}
                  </label>
                );
              })}
              {selected.length > 0 && (
                <button type="button" className="text-xs text-indigo-600 hover:underline" onClick={() => setSelected([])}>
                  Use all documents
                </button>
              )}
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              maxLength={2000}
              placeholder="Ask about your documents…"
              aria-label="Your question"
              disabled={readyDocs.length === 0}
              className="min-h-[2.75rem] flex-1 resize-none rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/30 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-900"
            />
            <Button type="submit" loading={pending} disabled={!question.trim() || readyDocs.length === 0}>
              Ask
            </Button>
          </div>
        </form>
      </section>
    </div>
  );
}
