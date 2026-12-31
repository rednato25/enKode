import { formatSize } from "./units";

/** One drive of `film queue-space --json`; `short` is the first entry that does not fit. */
export interface QueueSpace {
  drive: string;
  free: number;
  needed: number;
  short: string | null;
}

const size = (bytes: number) => formatSize(bytes / 1024 ** 2);

/** "Needs about 210 GB on E:, 160 GB free: full at job 4." */
export function queueSpaceText({ drive, free, needed, short }: QueueSpace, entries: readonly string[]): string {
  const text = `Needs about ${size(needed)} on ${drive}, ${size(free)} free`;
  if (!short) return `${text}.`;
  const at = entries.indexOf(short);
  return `${text}: ${at < 0 ? "it does not fit" : `full at job ${at + 1}`}. Free some space in Storage first.`;
}
