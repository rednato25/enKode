import { useMemo, useRef, useState } from "react";
import { queueProgressLines } from "../../lib/queue";
import { useFollowTail } from "../../lib/useFollowTail";
import { Button } from "../Button";
import { JumpToLatest } from "../JumpToLatest";

/** What the runner did, newest at the bottom, with the raw log behind a disclosure. */
export function QueueActivity({ log }: { log: string | null | undefined }) {
  const listRef = useRef<HTMLOListElement>(null);
  const [copied, setCopied] = useState(false);
  const raw = log?.trim() ?? "";
  const lines = useMemo(() => queueProgressLines(log, 16), [log]);
  const tail = useFollowTail(listRef, lines);

  const copyRaw = async () => {
    try {
      await navigator.clipboard.writeText(raw);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="card qactivity">
      <div className="qcardhead">
        <h2>Activity</h2>
      </div>
      {lines.length ? (
        <div className="followbox">
          <ol className="qprogress" aria-label="Queue activity" ref={listRef} onScroll={tail.onScroll}>
            {lines.map((line, index) => (
              <li key={`${line.time ?? ""}-${index}-${line.text}`} data-tone={line.tone}>
                <time>{line.time ?? ""}</time>
                <span>{line.text}</span>
              </li>
            ))}
          </ol>
          <JumpToLatest tail={tail} />
        </div>
      ) : (
        <div className="qemptyline">Nothing has run yet.</div>
      )}
      <details className="qdisclosure qraw">
        <summary>Raw log, last 80 lines</summary>
        <pre className="qlog">{raw || "(empty)"}</pre>
        <Button size="sm" variant="ghost" disabled={!raw} onClick={() => void copyRaw()}>
          {copied ? "Copied" : "Copy raw log"}
        </Button>
      </details>
    </section>
  );
}
