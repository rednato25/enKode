/** What `film subs-check --json` says about one subtitle file. */
export interface SyncTrack {
  index: number;
  file: string;
  name: string;
  state: "ok" | "shift" | "fps" | "cut" | "uneven" | "unsure" | "few" | "unreadable";
  summary: string;
  cues: number;
  /** [film second, seconds to add there] */
  windows: [number, number][];
  confirmed: boolean;
  issues: { key: string; text: string }[];
  /** Words changed since the copy made for the AI; null without a copy. */
  text: { changed: number; before: string[]; after: string[] } | null;
  fixable: boolean;
}

export interface SyncReport {
  sound: string | null;
  reference: { name: string; file: string | null; disc: boolean } | null;
  tracks: SyncTrack[];
  codes: { index: number; lang: string; better: string }[];
}

export interface SyncFix {
  index: number;
  ok: boolean;
  text: string;
}

export const syncCheckArgs = (dir: string, disc: boolean) => ["subs-check", "--json", ...(disc ? ["--disc"] : []), "--dir", dir];
export const syncFixArgs = (dir: string, indexes: readonly number[]) => ["subs-fix", "--json", "--dir", dir, ...indexes.map(String)];
export const syncBriefArgs = (dir: string, indexes: readonly number[]) => ["subs-brief", "--json", "--dir", dir, ...indexes.map(String)];

/** The files that need a look, worst first is not needed: they keep the order of the page. */
export const needsLook = (track: SyncTrack) => track.state !== "ok" || track.issues.length > 0 || Boolean(track.text?.changed);

/** One line: what was compared with what. */
export function measuredBy({ sound, reference }: SyncReport): string {
  if (reference) return `Measured against ${reference.disc ? "the disc's own subtitles" : reference.name}${sound ? " and the sound of the film" : ""}.`;
  return sound
    ? "Measured against the sound only: no file was good enough to be the reference."
    : "No sound was found for this film, so nothing could be measured. Run audio first, or connect the source.";
}
