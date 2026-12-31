import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../../lib/errors";
import { newVideos, tierGroup, type Codec, type ReleaseGroups, type Tier } from "../../lib/newFilm";
import {
  EMPTY_PARTS,
  numberEpisodes,
  type NameParts,
  type NameRow,
  type NameSuggestion,
} from "../../lib/releaseName";
import { pickedParts, type LookupTitle, type TitlePick, type TitleQuery } from "../../lib/titleMatch";

/** What TMDb said about a source. */
export interface TitleMatch {
  status: "searching" | "found" | "several" | "none" | "failed" | "chosen";
  pick: TitlePick | null;
  error?: string;
}

/** A source with the parts the user typed; a new suggestion does not replace those. */
export interface FormRow extends NameRow {
  edited: Partial<Record<keyof NameParts, true>>;
  /** Missing while nothing was searched. */
  match?: TitleMatch;
  /** Title and year as the file and its folder say. */
  fromFile?: Pick<NameParts, "title" | "year">;
  /** What `match` was searched with. */
  matchKey?: string;
  /** Length of the file. */
  minutes?: number | null;
  /** The audio part of the source as it is, and per original language. */
  audioTags?: { source: string; byLanguage: Record<string, string> };
}

/** Runs `film suggest-names` for one file. */
export type SuggestNames = (args: string[]) => Promise<NameSuggestion[]>;

interface NameRowsOptions {
  initialRows: FormRow[];
  initialFiles: string[];
  codec: Codec;
  tier: Tier;
  /** null: the engine cannot suggest names. */
  suggest: SuggestNames | null;
  /** null: no TMDb key. */
  lookup: LookupTitle | null;
  /** The user's release groups. */
  groups?: ReleaseGroups;
}

/** Each file takes about a second to read. */
const READS_AT_ONCE = 3;
const PART_KEYS = Object.keys(EMPTY_PARTS) as (keyof NameParts)[];

function applySuggestion(row: FormRow, found: NameSuggestion): FormRow {
  const next: FormRow = {
    ...row,
    reading: false,
    error: found.error,
    fromFile: { title: found.title, year: found.year },
    minutes: found.duration ? Math.round(found.duration / 60) : null,
    audioTags: { source: found.audio, byLanguage: found.audio_tags ?? {} },
  };
  for (const key of PART_KEYS) if (!row.edited[key]) next[key] = found[key] ?? "";
  return withMatch(next, row.match);
}

/** Title and year follow the match, except where the user typed. */
function withMatch(row: FormRow, match: TitleMatch | undefined): FormRow {
  const next: FormRow = { ...row, match };
  if (row.audioTags && !row.edited.audio) {
    next.audio = row.audioTags.byLanguage[match?.pick?.result.originalLanguage ?? ""] ?? row.audioTags.source;
  }
  const parts = match?.pick ? pickedParts(match.pick) : row.fromFile;
  if (!parts) return next;
  if (!row.edited.title) next.title = parts.title || row.title;
  if (!row.edited.year) next.year = parts.year || (row.fromFile?.year ?? "");
  return next;
}

const queryOf = (found: NameSuggestion): TitleQuery => ({
  kind: found.season || found.episode ? "tv" : "movie",
  title: found.title,
  year: found.year,
  minutes: found.season || found.episode || !found.duration ? null : found.duration / 60,
});
const queryKey = ({ kind, title, year }: TitleQuery) => `${kind}|${title}|${year}`.toLowerCase();

/** The files to create, with their release name parts read from the sources. */
export function useNameRows({ initialRows, initialFiles, codec, tier, suggest, lookup, groups }: NameRowsOptions) {
  const [rows, setRows] = useState<FormRow[]>(initialRows);
  const [series, setSeriesState] = useState(false);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const options = useRef({ codec, tier, series, suggest, lookup, groups });
  options.current = { codec, tier, series, suggest, lookup, groups };
  /** Newest request per file; an older answer is ignored. */
  const versions = useRef(new Map<string, number>());
  const waiting = useRef<{ src: string; version: number }[]>([]);
  const active = useRef(0);
  const closed = useRef(false);
  /** What was searched for each file, so a new tier does not search again or undo a choice. */
  const searched = useRef(
    new Map(initialRows.flatMap((row) => (row.match && row.matchKey ? [[row.src, row.matchKey] as const] : []))),
  );
  /** The episodes of a series share one search. */
  const shows = useRef(new Map<string, ReturnType<LookupTitle>>());

  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  const match = useCallback(async (found: NameSuggestion) => {
    const run = options.current.lookup;
    if (!run || found.error !== null || !found.title) return;
    const { src } = found;
    const query = queryOf(found);
    const key = queryKey(query);
    if (searched.current.get(src) === key) return;
    searched.current.set(src, key);
    const set = (next: TitleMatch) => {
      if (closed.current || searched.current.get(src) !== key) return;
      setRows((current) =>
        current.map((row) => (row.src === src ? { ...withMatch(row, next), matchKey: key } : row)),
      );
    };
    set({ status: "searching", pick: null });
    const shared = query.kind === "tv" ? shows.current.get(key) : undefined;
    const answer = shared ?? run(query);
    if (query.kind === "tv") shows.current.set(key, answer);
    try {
      const { pick, several } = await answer;
      set({ status: pick ? "found" : several ? "several" : "none", pick });
    } catch (caught) {
      shows.current.delete(key);
      set({ status: "failed", pick: null, error: errorText(caught) });
    }
  }, []);

  const work = useCallback(async () => {
    if (active.current >= READS_AT_ONCE) return;
    active.current += 1;
    for (let job = waiting.current.shift(); job && !closed.current; job = waiting.current.shift()) {
      const { src, version } = job;
      if (versions.current.get(src) !== version) continue;
      const { codec: useCodec, tier: useTier, series: asSeries, suggest: run } = options.current;
      const args = ["suggest-names", "--json", "--codec", useCodec, "--tier", useTier];
      let found: NameSuggestion | undefined;
      let error = "The file could not be read.";
      try {
        [found] = (await run?.([...args, ...(asSeries ? ["--series"] : []), src])) ?? [];
      } catch (caught) {
        error = errorText(caught);
      }
      if (closed.current || versions.current.get(src) !== version) continue;
      setRows((current) =>
        current.map((row) =>
          row.src !== src ? row : found ? applySuggestion(row, found) : { ...row, reading: false, error },
        ),
      );
      if (found) void match({ ...found, src });
    }
    active.current -= 1;
  }, [match]);

  const read = useCallback(
    (sources: readonly string[]) => {
      if (!options.current.suggest) return;
      for (const src of sources) {
        const version = (versions.current.get(src) ?? 0) + 1;
        versions.current.set(src, version);
        waiting.current.push({ src, version });
      }
      const reading = new Set(sources);
      setRows((current) => current.map((row) => (reading.has(row.src) ? { ...row, reading: true } : row)));
      for (let index = 0; index < READS_AT_ONCE; index += 1) void work();
    },
    [work],
  );

  const addFiles = useCallback(
    (paths: readonly string[]) => {
      const { codec: useCodec, tier: useTier, suggest: run } = options.current;
      const added = newVideos(rowsRef.current.map((row) => row.src), paths);
      if (!added.length) return;
      setRows((current) => [
        // A name typed for one film does not follow it into a series.
        ...current.map((row) => ({ ...row, typedName: null })),
        ...added.map((src) => ({
          ...EMPTY_PARTS,
          src,
          codec: useCodec,
          group: tierGroup(useTier, options.current.groups),
          reading: run !== null,
          error: null,
          typedName: null,
          edited: {},
        })),
      ]);
      read(added);
    },
    [read],
  );

  const start = useRef<readonly string[]>(initialFiles);
  useEffect(() => {
    addFiles(start.current);
    start.current = [];
  }, [addFiles]);

  const setSeries = useCallback(
    (on: boolean) => {
      setSeriesState(on);
      options.current = { ...options.current, series: on };
      read(rowsRef.current.map((row) => row.src));
    },
    [read],
  );

  // Codec and tier are part of the name, and the tier decides the main audio track.
  const named = useRef(`${codec} ${tier}`);
  useEffect(() => {
    if (named.current === `${codec} ${tier}`) return;
    named.current = `${codec} ${tier}`;
    setRows((current) => current.map((row) => ({ ...row, codec, group: tierGroup(tier, options.current.groups) })));
    read(rowsRef.current.map((row) => row.src));
  }, [codec, read, tier]);

  const setPart = useCallback((src: string, key: keyof NameParts, value: string) => {
    setRows((current) =>
      current.map((row) => (row.src === src ? { ...row, [key]: value, edited: { ...row.edited, [key]: true } } : row)),
    );
  }, []);

  const setAll = useCallback((key: keyof NameParts, value: string) => {
    setRows((current) => current.map((row) => ({ ...row, [key]: value, edited: { ...row.edited, [key]: true } })));
  }, []);

  /** The film or series the user says it is; null for none. Every episode of the series follows. */
  const setPick = useCallback((src: string, pick: TitlePick | null) => {
    setRows((current) => {
      const chosen = current.find((row) => row.src === src);
      if (!chosen) return current;
      const together = (row: FormRow) =>
        row.src === src || (Boolean(row.episode) && row.matchKey !== undefined && row.matchKey === chosen.matchKey);
      return current.map((row) =>
        together(row)
          ? withMatch(
              { ...row, typedName: null, edited: { ...row.edited, title: undefined, year: undefined } },
              { status: pick ? "found" : "chosen", pick },
            )
          : row,
      );
    });
  }, []);

  /** Number the files in their current order, starting here. */
  const setFirstEpisode = useCallback((text: string) => {
    setRows((current) => {
      const numbers = numberEpisodes(text, current.length);
      return current.map((row, index) => ({
        ...row,
        // Until it is a number, only the first row shows what is typed.
        episode: numbers?.[index] ?? (index === 0 ? text : row.episode),
        edited: { ...row.edited, episode: true },
      }));
    });
  }, []);

  const setTypedName = useCallback((name: string) => {
    setRows((current) => current.map((row, index) => (index === 0 ? { ...row, typedName: name } : row)));
  }, []);

  const remove = useCallback((src: string) => {
    versions.current.delete(src);
    searched.current.delete(src);
    setRows((current) => current.filter((row) => row.src !== src));
  }, []);

  const move = useCallback((src: string, step: number) => {
    setRows((current) => {
      const from = current.findIndex((row) => row.src === src);
      const to = from + step;
      if (from < 0 || to < 0 || to >= current.length) return current;
      const next = [...current];
      next.splice(to, 0, ...next.splice(from, 1));
      return next;
    });
  }, []);

  return { rows, series, addFiles, setSeries, setPart, setAll, setFirstEpisode, setTypedName, setPick, remove, move };
}

export type NameRowsController = ReturnType<typeof useNameRows>;
