"use client";

import { Fragment } from "react";
import { documentsApi, type ChatMessage, type Source } from "@/lib/api";

/** documentId -> current version id, used to tell whether a citation still points at live text. */
export type CurrentVersions = Map<string, string | null>;

function sourceHref(s: Source) {
  // #page=N makes the browser's PDF viewer open at the cited page.
  return `${documentsApi.fileUrl(s.documentId)}#page=${s.pageNumber}`;
}

/** Renders answer text, turning [n] into links to the matching source. */
function AnswerText({ text, sources, messageId }: { text: string; sources: Source[]; messageId: string }) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {parts.map((part, i) => {
        const m = part.match(/^\[(\d+)\]$/);
        const source = m && sources.find((s) => s.n === Number(m[1]));
        if (!source) return <Fragment key={i}>{part}</Fragment>;
        return (
          <a
            key={i}
            href={`#src-${messageId}-${source.n}`}
            className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-indigo-100 px-1 align-text-top text-xs font-semibold text-indigo-700 hover:bg-indigo-200 dark:bg-indigo-950 dark:text-indigo-300"
            title={`${source.documentTitle}, page ${source.pageNumber}`}
          >
            {source.n}
          </a>
        );
      })}
    </p>
  );
}

export function MessageView({ message, current }: { message: ChatMessage; current: CurrentVersions }) {
  if (message.role === "USER") {
    return (
      <div className="flex justify-end" data-testid="user-message">
        <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-white">
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }

  const refused = message.refused ?? (!message.redacted && message.sources.length === 0);

  return (
    <div className="flex justify-start" data-testid="assistant-message" data-refused={refused} data-redacted={message.redacted}>
      <div
        className={[
          "max-w-[85%] space-y-3 rounded-2xl rounded-bl-sm border px-4 py-3",
          refused || message.redacted
            ? "border-zinc-200 bg-zinc-50 text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
            : "border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950",
        ].join(" ")}
      >
        {message.redacted ? (
          <p className="italic">{message.content}</p>
        ) : (
          <AnswerText text={message.content} sources={message.sources} messageId={message.id} />
        )}

        {message.sources.length > 0 && (
          <ol className="space-y-2 border-t border-zinc-100 pt-3 dark:border-zinc-800" data-testid="sources">
            {message.sources.map((s) => {
              const currentVersion = current.get(s.documentId);
              const outdated = current.size > 0 && currentVersion !== undefined && currentVersion !== s.versionId;
              const missing = current.size > 0 && currentVersion === undefined;
              return (
                <li key={s.n} id={`src-${message.id}-${s.n}`} className="text-sm" data-testid="source">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-semibold text-indigo-700 dark:text-indigo-300">[{s.n}]</span>
                    {outdated || missing ? (
                      <span className="font-medium">{s.documentTitle}</span>
                    ) : (
                      <a
                        href={sourceHref(s)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium hover:underline"
                        data-testid="source-link"
                      >
                        {s.documentTitle}
                      </a>
                    )}
                    <span className="text-zinc-500" data-testid="source-page">
                      page {s.pageNumber}
                    </span>
                    {outdated && (
                      <span className="rounded bg-amber-50 px-1.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                        from an older version
                      </span>
                    )}
                  </div>
                  <blockquote className="mt-1 line-clamp-4 whitespace-pre-line border-l-2 border-zinc-200 pl-3 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
                    {s.quote}
                  </blockquote>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </div>
  );
}
