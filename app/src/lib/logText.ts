export interface ActionProgress {
  label: string;
  percent: number;
}

export interface ActionStatus {
  /** Current phase, or the progress label when a percentage is available. */
  label: string;
  /** Known numeric progress, or null while the tool only reports time. */
  percent: number | null;
  /** File being indexed, frames indexed, or script being opened. */
  detail?: string;
  /** Elapsed time reported by the tool (for example 6:01). */
  elapsed?: string;
  remaining?: string;
}

/**
 * film.py and the comparison tool write progress with carriage returns (`\r`). A
 * plain <pre> then shows every update as a new paragraph. Keep the last line for
 * each progress prefix (the token before " [") and for ffmsindex indexing lines,
 * and preserve all other lines in order.
 */
export function normalizeActionLog(text: string): string {
  const parts = text
    .split(/[\r\n]+/)
    .map((line) => line.replace(/\s+$/, ""))
    .filter((line) => line.trim().length > 0);
  const result: string[] = [];
  const progress = new Map<string, number>();

  for (const line of parts) {
    if (/^#GUI#progress\s+\d+%$/.test(line.trim())) continue;
    const indexing = /^(Indexing, please wait\.\.\.)\s+\d+%$/.exec(line.trim());
    if (indexing) {
      const key = indexing[1];
      const existing = progress.get(key);
      if (existing === undefined) {
        progress.set(key, result.length);
        result.push(line);
      } else {
        result[existing] = line;
      }
      continue;
    }
    // Progress labels can contain more than one word (for example "encode x264"),
    // so keep the full prefix before the bar as the key.
    const match = /^\s*(.+?)\s+\[[#-]+\]/.exec(line);
    if (!match) {
      result.push(line);
      continue;
    }
    const key = match[1];
    const existing = progress.get(key);
    if (existing === undefined) {
      progress.set(key, result.length);
      result.push(line);
    } else {
      result[existing] = line;
    }
  }

  return result.join("\n");
}

function progressFromLine(line: string): ActionProgress | null {
  let match = /^#GUI#progress\s+(\d{1,3})%$/.exec(line);
  if (match) {
    return { label: "mkvmerge", percent: Math.min(100, Number(match[1])) };
  }
  match = /^Indexing, please wait\.\.\.\s+(\d{1,3})%$/.exec(line);
  if (match) {
    return { label: "Indexing", percent: Math.min(100, Number(match[1])) };
  }
  match = /^(.+?)\s+\[[#-]+\]\s+(?:\d+\/\d+\s+)?(\d{1,3}(?:\.\d+)?)%(?:\s|$)/.exec(line);
  if (match) {
    const percent = Number(match[2]);
    if (Number.isFinite(percent)) {
      return {
        label: match[1].trim() || "Progress",
        percent: Math.min(100, Math.max(0, percent)),
      };
    }
  }
  return null;
}

export function actionProgress(text: string): ActionProgress | null {
  const lines = text.split(/[\r\n]+/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line) continue;
    const progress = progressFromLine(line);
    if (progress) return progress;
  }
  return null;
}

/**
 * A live action can be between numeric progress lines. compare-tool.ps1 prints
 * FFMS2/BestSource indexing steps without a percentage, and run_prog-based
 * helpers (audio conversion, RPU extraction) only print `label  elapsed m:ss`.
 * Return that phase when it is the latest signal, without inventing a percentage.
 */
export function actionStatus(text: string): ActionStatus | null {
  const lines = text.split(/[\r\n]+/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line) continue;

    const progress = progressFromLine(line);
    if (progress) {
      const status: ActionStatus = { label: progress.label, percent: progress.percent };
      if (progress.label === "Indexing") {
        let detail: string | undefined;
        for (let previousIndex = index - 1; previousIndex >= 0; previousIndex -= 1) {
          const previous = lines[previousIndex].trim();
          if (!previous) continue;
          const ffms = /^indexing with FFMS2(?: \(may take a while\))?:\s*(.+)$/i.exec(previous);
          const best = /^preparing BestSource index(?: \(may take a while\))?:\s*(.+)$/i.exec(previous);
          const named = ffms ?? best;
          if (named) {
            detail = named[1].trim();
            break;
          }
          if (/^(?:FFMS2 )?index ok:|^Script:/i.test(previous)) break;
        }
        if (detail) {
          status.label = "FFMS2 index";
          status.detail = detail;
        }
      }
      const elapsed = /\belapsed\s+(\d+(?::\d+)+)/i.exec(line);
      const remaining = /\bremaining\s+(\d+(?::\d+)+)/i.exec(line);
      if (elapsed) status.elapsed = elapsed[1];
      if (remaining) status.remaining = remaining[1];
      return status;
    }

    let match = /^indexing with FFMS2(?: \(may take a while\))?:\s*(.+)$/i.exec(line);
    if (match) {
      return { label: "FFMS2 index", percent: null, detail: match[1].trim() };
    }
    match = /^FFMS2 index ok:\s*([\d,]+)\s+(?:frames?|cadre)\s*$/i.exec(line);
    if (match) {
      return { label: "FFMS2 index ready", percent: null, detail: `${match[1]} frames` };
    }
    match = /^using BestSource fallback:\s*(.+)$/i.exec(line);
    if (match) {
      return { label: "BestSource fallback", percent: null, detail: match[1].trim() };
    }
    match = /^preparing BestSource index(?: \(may take a while\))?:\s*(.+)$/i.exec(line);
    if (match) {
      return { label: "BestSource index", percent: null, detail: match[1].trim() };
    }
    match = /^index ok:\s*([\d,]+)\s+(?:frames?|cadre)\s*$/i.exec(line);
    if (match) {
      return { label: "BestSource index ready", percent: null, detail: `${match[1]} frames` };
    }
    match = /^Script:\s*(.+)$/i.exec(line);
    if (match) {
      const name = /(?:^|[\\/])([^\\/]+)$/.exec(match[1])?.[1] ?? match[1].trim();
      return { label: "Opening VSView", percent: null, detail: name };
    }
    if (/^VSView started\.?$/i.test(line)) {
      return { label: "VSView opened", percent: null };
    }
    if (/^crop: measuring black bars on \d+ frames/i.test(line)) {
      return { label: "Crop: indexing source", percent: null };
    }
    match = /^(.+?)\s+elapsed\s+(\d+(?::\d+)+)\s*$/i.exec(line);
    if (match) {
      return { label: match[1].trim(), percent: null, elapsed: match[2] };
    }
  }
  return null;
}

/** m:ss, or h:mm:ss once the action passes an hour. Input is milliseconds. */
export function formatElapsed(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`;
}
