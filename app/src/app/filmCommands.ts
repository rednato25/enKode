import type { Film } from "../data/types";
import { joinPath } from "../lib/platform";
import { sampleArgs, type SampleRequest } from "../lib/queue";
import type { FinalActionKey, FinalRunOptions } from "../screens/FinalScreen";

/** film.py arguments for the commands of one film. Pure, so each one is tested. */

export function runTestsArgs(
  filmDir: string,
  value: string,
  variants: readonly string[],
  mode: "crf" | "bitrate",
  sample?: SampleRequest,
): string[] {
  return [
    "test",
    ...(mode === "bitrate" ? ["--abr", value] : [value]),
    ...variants.flatMap((variant) => ["--variant", variant]),
    ...sampleArgs(sample),
    "--dir",
    filmDir,
  ];
}

/** Settings against each other at the same bitrate; no CRF comes out of it. */
export function quickCompareArgs(filmDir: string, variants: readonly string[]): string[] {
  return ["test", "--quick", ...variants.flatMap((variant) => ["--variant", variant]), "--dir", filmDir];
}

export interface EncodeOptions {
  crf: string | null;
  noMux: boolean;
  /** Encode again although a finished video with the same settings exists. */
  force?: boolean;
  /** Only audio and mux are left. Offered only while the video fits the settings of the film. */
  resume?: boolean;
  /** The engine can promise not to encode when it resumes. */
  reuseOnly?: boolean;
}

export function encodeArgs(filmDir: string, options: EncodeOptions): string[] {
  const args = ["encode", "--dir", filmDir];
  if (options.crf !== null) args.push("--crf", options.crf);
  if (options.noMux) args.push("--no-mux");
  if (options.resume && options.reuseOnly) args.push("--reuse-only");
  if (options.force && !options.resume) args.push("--force");
  return args;
}

/** `pairs` are film.json assignments, for example `crf=19`. */
export function setArgs(filmDir: string, pairs: readonly string[]): string[] {
  return ["set", "--dir", filmDir, ...pairs];
}

/** Like setArgs, and rebuilds video.vpy. */
export function setVideoArgs(filmDir: string, pairs: readonly string[]): string[] {
  return ["set", "--vpy", "--dir", filmDir, ...pairs];
}

/** Without a name the engine takes the one the final MKV has now. */
export function renameArgs(filmDir: string, name?: string): string[] {
  return ["rename", ...(name === undefined ? [] : [name]), "--dir", filmDir];
}

export function edgesArgs(filmDir: string, flag?: "--clear" | "--view"): string[] {
  return ["edges", ...(flag ? [flag] : []), "--dir", filmDir];
}

export function removeSubtitlesArgs(filmDir: string, indexes: readonly number[]): string[] {
  return ["subs-remove", "--dir", filmDir, ...indexes.map(String)];
}

export function discoverSubtitlesArgs(filmDir: string): string[] {
  return ["subs-discover", "--dir", filmDir];
}

export function importSourceSubtitlesArgs(filmDir: string): string[] {
  return ["subs-source", "--dir", filmDir, "--pgs"];
}

export function audioArgs(filmDir: string): string[] {
  return ["audio", "--no-ask", "--dir", filmDir];
}

/** Add every audio track of the other version or cut files; the engine keeps their paths. */
export function addAudioArgs(filmDir: string, files: readonly string[]): string[] {
  return ["audio-add", "--dir", filmDir, ...files.flatMap((file) => ["--file", file])];
}

/** `pgs` null keeps the PGS policy saved in film.json. */
export function muxArgs(filmDir: string, pgs: boolean | null = null): string[] {
  return ["mux", "--no-ask", ...(pgs === null ? [] : [pgs ? "--pgs" : "--no-pgs"]), "--dir", filmDir];
}

export function compareArgs(
  filmDir: string,
  options: { extras?: readonly string[]; baked?: boolean; update?: boolean; align?: boolean; reupscaled?: boolean },
): string[] {
  if (options.reupscaled) return ["reupscaled", "--dir", filmDir];
  return [
    "compare",
    "--no-ask",
    ...(options.update ? ["--update"] : []),
    ...(options.align ? ["--align"] : []),
    ...(options.baked ? ["--baked"] : []),
    ...(options.extras ?? []).map((extra) => extra.trim()).filter(Boolean),
    "--dir",
    filmDir,
  ];
}

export interface FilmCommand {
  label: string;
  args: string[];
}

/** The command behind a Final button, or null when the film lacks what it needs. */
export function finalCommand(
  film: Pick<Film, "path" | "tags" | "finalName">,
  action: FinalActionKey,
  options?: FinalRunOptions,
): FilmCommand | null {
  const filmDir = film.path;
  if (!filmDir) return null;
  const withDir = (...command: string[]) => [...command, "--dir", filmDir];
  switch (action) {
    case "check":
      return { label: "Run check", args: withDir("check") };
    case "teste":
      return { label: "Build test table", args: withDir("teste") };
    case "compare":
      return { label: "Run compare", args: compareArgs(filmDir, options ?? {}) };
    case "descriere":
      return { label: "Build description", args: withDir("descriere") };
    case "plot":
      return { label: "Build plots", args: withDir("plot") };
    case "tags": {
      const { imdb, tmdb, tvdb } = film.tags ?? {};
      if (!imdb || !tmdb) return null;
      return { label: "Write IDs", args: withDir("tags", imdb, tmdb, "--tvdb", tvdb ?? "") };
    }
    case "cll": {
      const file =
        options?.cllFile?.trim() || (film.finalName ? joinPath(filmDir, film.finalName) : "");
      if (!file) return null;
      return {
        label: "Measure CLL",
        args: withDir("cll", "--file", file, ...(options?.cllSet ? ["--set"] : [])),
      };
    }
    case "worst":
      return { label: "Open weakest places", args: withDir("worst", "--final") };
    case "verify":
      return { label: "Verify final", args: withDir("verify") };
    case "vmaf":
      return { label: "Full final VMAF", args: withDir("vmaf") };
  }
}
