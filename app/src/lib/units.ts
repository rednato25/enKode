export { formatDecimal, formatThousands } from "./film-mapping/format";
import { formatThousands } from "./film-mapping/format";

/** "1 h 53 min", "12 min", "40 s" */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(0, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
}

export const formatKbps = (kbps: number) => `${formatThousands(kbps)} kb/s`;

/** MiB as "11.4 GB" or "820 MB", counted like Windows Explorer. */
export function formatSize(mib: number): string {
  if (mib >= 1024 * 1000) return `${(mib / 1024 ** 2).toFixed(2)} TB`;
  if (mib >= 1000) return `${(mib / 1024).toFixed(1)} GB`;
  return `${Math.round(mib)} MB`;
}

/** Local clock time, with the weekday when it is not today: "01:12", "Thu 01:12". */
export function formatClock(at: Date, now = new Date()): string {
  const time = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (at.toDateString() === now.toDateString()) return time;
  return `${at.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
}

/** "2026-12-22 21:40" or an engine timestamp as "22 Dec, 21:40"; the text itself when it is not a date. */
export function formatStamp(text: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(text);
  if (!match) return text;
  const month = new Date(2000, Number(match[2]) - 1, 1).toLocaleDateString("en-GB", { month: "short" });
  return `${Number(match[3])} ${month}${match[4] ? `, ${match[4]}` : ""}`;
}
