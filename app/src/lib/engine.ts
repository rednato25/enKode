import {
  readAudioDefaults,
  readEngineJobs,
  readFilmState,
  writeAudioDefaults,
  type CommandResult,
  type EngineFilmState,
  type EngineInfo,
  type EngineJob,
  type EngineStatePayload,
} from "./bridge";
import type { AudioDefaultsPayload, AudioDefaultsValues } from "./audioDefaults";
import { isWindowsStylePath } from "./platform";

export const ENGINE_LEGACY_WARNING = "Engine update needed. Run film deploy.";

export const REQUIRED_FEATURES = [
  "state_json",
  "shim",
  "jobs_json",
  "audio_defaults",
  "audio_routing_defaults",
  "subs_order",
  "state_no_jobs",
  "final_manifest",
  "verify_final",
  "cll_mode",
  "tests_vmaf",
  "final_vmaf",
  "worst_frames",
  "lang_variants",
  "english_output",
  "subs_remove_all",
  "subs_remove_many",
] as const;

export interface EngineStatus {
  info: EngineInfo | null;
  ready: boolean;
  issues: string[];
  error: string | null;
}

function commandError(label: string, result: CommandResult): string {
  const detail = (result.stderr || result.stdout || "").trim().slice(0, 600);
  return `${label} failed (code ${result.code ?? "?"})${detail ? `: ${detail}` : ""}`;
}

function parseResult<T>(label: string, result: CommandResult): T {
  if (result.code !== 0) throw new Error(commandError(label, result));
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error(`${label} returned invalid JSON.`);
  }
}

export function statusFromEngine(
  info: EngineInfo | null,
  extraIssues: string[] = [],
  error: string | null = null,
): EngineStatus {
  const issues = [...extraIssues];
  if (!info) {
    issues.push("film.py engine information is unavailable");
  } else {
    if (!info.commit) issues.push("film.py commit is missing");
    const features = new Set(info.features ?? []);
    for (const feature of REQUIRED_FEATURES) {
      if (!features.has(feature)) issues.push(`engine feature ${feature} is missing`);
    }
  }
  return { info, ready: issues.length === 0, issues, error };
}

export async function loadEngineState(
  python: string,
  filmPy: string,
  filmDir?: string,
  noJobs = false,
): Promise<EngineStatePayload> {
  const payload = parseResult<EngineStatePayload>(
    filmDir ? "film.py state --json --dir" : "film.py state --json",
    await readFilmState(python, filmPy, filmDir, noJobs),
  );
  if (payload?.schema !== 1 || !payload.engine || !Array.isArray(payload.films)) {
    throw new Error("film.py state --json returned an unexpected schema.");
  }
  return payload;
}

export async function loadEngineJobs(workDir: string, filmPy?: string): Promise<EngineJob[]> {
  const jobs = await readEngineJobs(workDir, filmPy);
  if (!Array.isArray(jobs)) {
    throw new Error("native job listing returned an unexpected schema.");
  }
  return jobs;
}

function parseAudioDefaults(label: string, result: CommandResult): AudioDefaultsPayload {
  const payload = parseResult<AudioDefaultsPayload>(label, result);
  if (
    payload?.schema !== 1 ||
    !payload.tiers?.compact ||
    !payload.tiers?.transparent ||
    typeof payload.tiers.compact.main_1_0_2_0 !== "number" ||
    typeof payload.tiers.transparent.main_1_0_2_0 !== "number" ||
    !["flac", "dee", "copy"].includes(payload.main_stereo_engine) ||
    !["dee", "flac", "copy"].includes(payload.main_surround_engine) ||
    !["atmos", "standard"].includes(payload.object_audio) ||
    typeof payload.commentary_aac !== "number"
  ) {
    throw new Error(`${label} returned an unexpected schema.`);
  }
  return payload;
}

export async function loadAudioDefaults(
  python: string,
  filmPy: string,
): Promise<AudioDefaultsPayload> {
  return parseAudioDefaults(
    "film.py audio-defaults --json",
    await readAudioDefaults(python, filmPy),
  );
}

export async function saveAudioDefaults(
  python: string,
  filmPy: string,
  values: AudioDefaultsValues,
): Promise<AudioDefaultsPayload> {
  return parseAudioDefaults(
    "film.py audio-defaults --set-json",
    await writeAudioDefaults(python, filmPy, JSON.stringify(values)),
  );
}

export function normalizePath(path: string | null | undefined): string {
  const value = path ?? "";
  const normalized = value.replace(/\//g, "\\").replace(/\\+$/, "");
  // Windows path identity is case-insensitive. POSIX paths are case-sensitive,
  // so `/work/Film` and `/work/film` must remain distinct matcher keys.
  return isWindowsStylePath(value) ? normalized.toLowerCase() : normalized;
}

export function findEngineFilm(
  films: EngineFilmState[],
  folder: string,
  path: string | undefined,
): EngineFilmState | undefined {
  const wantedPath = normalizePath(path);
  if (wantedPath) {
    return films.find((film) => normalizePath(film.dir) === wantedPath);
  }
  return films.find((film) => film.folder.toLowerCase() === folder.toLowerCase());
}
