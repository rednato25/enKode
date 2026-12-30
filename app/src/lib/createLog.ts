/** What the log of `film newbatch` (or `film new`) says about each source. */

export type CreateState = "waiting" | "running" | "done" | "failed";

export interface CreateItem {
  src: string;
  state: CreateState;
  /** What happens now, while running. */
  step: string;
  /** Folder of the created film. */
  dir?: string;
  error?: string;
}

const SECTION = /^=== \[(\d+)\/\d+\] .* ===$/;
const CREATED = /^written: (.+)[\\/]film\.json$/;
/** "  OK      E:\work\Name" in the final list. */
const LISTED = /^\s+OK\s+(.+)$/;
const FAILED = /^new batch: FAILED /;

/** Newest matching line wins. */
const STEPS: [RegExp, string][] = [
  [/^checking edges/i, "Checking dirty lines"],
  [/^auto crop/i, "Writing the plan"],
  [/^source has HDR10\+/i, "Writing the plan"],
  [/subtitle|^subs/i, "Importing subtitles"],
  [/^queue: added/i, "Added to the queue"],
];

function parseSection(src: string, lines: string[], ended: boolean): CreateItem {
  let dir: string | undefined;
  let step = "Reading the source";
  let error = "";
  let failed = false;
  for (const line of lines) {
    const created = CREATED.exec(line.trim());
    if (created) dir = created[1];
    if (/^ERROR:/i.test(line.trim())) error = line.trim().replace(/^ERROR:\s*/i, "");
    if (FAILED.test(line)) {
      failed = true;
      // "new batch: FAILED ep1.mkv: reason", when film.py itself broke.
      error ||= /^new batch: FAILED .*?\.\w+: (.+)$/.exec(line)?.[1] ?? "";
    }
    const known = STEPS.find(([pattern]) => pattern.test(line.trim()));
    if (known) step = known[1];
  }
  if (failed) return { src, state: "failed", step: "", error: error || "film.py could not create this film." };
  if (ended) return { src, state: "done", step: "", dir };
  return { src, state: "running", step, dir };
}

/**
 * One item per source, in creation order. `exit` is the exit code once the
 * process ended; sources it never reached count as failed then.
 */
export function parseCreateLog(log: string, sources: readonly string[], exit: string | null = null): CreateItem[] {
  const lines = log.split(/\r?\n/);
  const sections = new Map<number, string[]>();
  let current = sources.length === 1 && !lines.some((line) => SECTION.test(line)) ? 1 : 0;
  let summary = false;
  const listed: string[] = [];
  if (current) sections.set(current, []);
  for (const line of lines) {
    const start = SECTION.exec(line);
    if (start) {
      current = Number(start[1]);
      sections.set(current, []);
    } else if (/^new batch finished:/.test(line)) summary = true;
    else if (summary) {
      const done = LISTED.exec(line);
      if (done) listed.push(done[1].trim());
    } else sections.get(current)?.push(line);
  }
  const last = Math.max(0, ...sections.keys());
  let nextListed = 0;
  return sources.map((src, index) => {
    const section = sections.get(index + 1);
    if (!section) {
      return exit === null
        ? { src, state: "waiting", step: "" }
        : { src, state: "failed", step: "", error: "Creation stopped before this file." };
    }
    const ended = summary || index + 1 < last || exit === "0";
    const item = parseSection(src, section, ended);
    if (item.state === "running" && exit !== null) {
      const error = [...section].reverse().find((line) => /^\s*ERROR:/i.test(line));
      return {
        src,
        state: "failed",
        step: "",
        error: error?.trim().replace(/^ERROR:\s*/i, "") ?? "Creation stopped at this file.",
      };
    }
    if (item.state === "done" && summary) item.dir = listed[nextListed++] ?? item.dir;
    return item;
  });
}

/** Folder name of a created film, which is its id in the app. */
export function createdFilmId(item: CreateItem): string | null {
  return item.dir?.split(/[\\/]/).filter(Boolean).pop() ?? null;
}
