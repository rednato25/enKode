import type { SubtitleTrackData } from "../data/types";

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
  /** `key` is added when the report arrives: the track the code belongs to. */
  codes: { index: number; lang: string; better: string; key?: string }[];
  /** Full PGS tracks of the source with some forced lines in them; only after the disc was read. */
  forced?: { track: number; lang: string; lines: number; of: number }[];
}

export interface SyncFix {
  index: number;
  ok: boolean;
  text: string;
}

export const syncCheckArgs = (dir: string, disc: boolean) => ["subs-check", "--json", ...(disc ? ["--disc"] : []), "--dir", dir];
export const syncFixArgs = (dir: string, indexes: readonly number[]) => ["subs-fix", "--json", "--dir", dir, ...indexes.map(String)];
export const syncBriefArgs = (dir: string, indexes: readonly number[]) => ["subs-brief", "--json", "--dir", dir, ...indexes.map(String)];

type SyncSubtitle = Pick<SubtitleTrackData, "index" | "file" | "srcId">;

/** The same for a file however its path is written, and for a track of the source. */
export const syncKey = ({ file, srcId }: Pick<SyncSubtitle, "file" | "srcId">): string =>
  srcId === undefined ? file.replace(/\\/g, "/").toLowerCase() : `source ${srcId}`;

/** `index` counts the rows of film.json at the time of the check: remember which tracks they were. */
export function rememberTracks(report: SyncReport, subs: readonly SyncSubtitle[]): SyncReport {
  return {
    ...report,
    codes: report.codes.map((code) => {
      const track = report.tracks.find(({ index }) => index === code.index) ?? subs.find(({ index }) => index === code.index);
      return track ? { ...code, key: syncKey(track) } : code;
    }),
  };
}

/** The report for the rows film.json has now: removed files are gone, the others have their new index. */
export function reportForRows(report: SyncReport, subs: readonly SyncSubtitle[]): SyncReport {
  const now = new Map(subs.map((track) => [syncKey(track), track.index]));
  return {
    ...report,
    tracks: report.tracks.flatMap((track) => {
      const index = now.get(syncKey(track));
      return index === undefined ? [] : [{ ...track, index }];
    }),
    codes: report.codes.flatMap((code) => {
      const index = code.key === undefined ? undefined : now.get(code.key);
      return index === undefined ? [] : [{ ...code, index }];
    }),
  };
}

/** The files that need a look, worst first is not needed: they keep the order of the page. */
export const needsLook = (track: SyncTrack) => track.state !== "ok" || track.issues.length > 0 || Boolean(track.text?.changed);

/** One line: what was compared with what. */
export function measuredBy({ sound, reference }: SyncReport): string {
  if (reference) return `Measured against ${reference.disc ? "the disc's own subtitles" : reference.name}${sound ? " and the sound of the film" : ""}.`;
  return sound
    ? "Measured against the sound only: no file was good enough to be the reference."
    : "No sound was found for this film, so nothing could be measured. Run audio first, or connect the source.";
}
