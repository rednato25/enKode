import { useEffect, useRef } from "react";
import type { PushToast } from "../components/Toast";
import type { Film } from "../data/types";
import { notifyJob, type QueueInfo } from "../lib/bridge";
import { DONE_TEXT, doneLines, queueDone } from "../lib/queueDone";

interface QueueDoneOptions {
  queue: QueueInfo | null;
  films: Film[];
  notifications: boolean;
  pushToast: PushToast;
  openFilmTab: (filmId: string, tab: "tests" | "final") => void;
}

/** Says when the queue finished something: the user has to choose a CRF, or can publish. */
export function useQueueDone({ queue, films, notifications, pushToast, openFilmTab }: QueueDoneOptions): void {
  /** What was done before the app looked is not news. */
  const seen = useRef<Set<string> | null>(null);
  /** The entry leaves queue.txt together with its line in the log, so the text of the poll before is needed. */
  const before = useRef<string | null>(null);
  useEffect(() => {
    if (!queue) return;
    const lines = doneLines(queue.logTail);
    const fresh = seen.current === null ? [] : lines.filter((line) => !seen.current?.has(line));
    seen.current = new Set(lines);
    const entries = before.current;
    before.current = queue.txt;
    for (const { film, folder, kind, line } of queueDone(fresh, `${entries ?? ""}\n${queue.txt ?? ""}`, films)) {
      const { title, body, action, tab } = DONE_TEXT[kind];
      const name = film?.title ?? folder;
      pushToast(`${name}: ${title}. ${body}`, film ? { label: action, run: () => openFilmTab(film.id, tab) } : undefined);
      if (!notifications) continue;
      void notifyJob({
        title: `${name}: ${title}`,
        body,
        filmId: film?.id ?? "",
        filmTitle: name,
        label: `Queue, ${line}`,
        logPath: "",
        ok: true,
      }).catch((caught: unknown) => console.error("Queue notification failed", caught));
    }
  }, [films, notifications, openFilmTab, pushToast, queue]);
}
