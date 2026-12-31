import type { QuickCompare } from "./quickCompare";
import type { SystemInfo } from "./problemReport";
import { isTauri, invoke } from "@tauri-apps/api/core";

export interface EnvironmentInfo {
  workDir: string;
  toolsDir: string;
  filmPy: string;
  python: string;
  vsview: string;
  platform: string;
  workExists: boolean;
  filmPyExists: boolean;
  pythonExists: boolean;
  vsviewExists: boolean;
}

export interface FilmFolder {
  folder: string;
  path: string;
  modified: number;
}

export interface FilmBundle {
  filmJson: string | null;
  planTxt: string | null;
  encodeJson: string | null;
  testsResultTxt: string | null;
  testsVariantsJson: string | null;
  testsCrfPointsJson: string | null;
  /** tests/checks.json: B-frames of each test and tests made with other settings. */
  testsChecksJson: string | null;
  /** Only while film test runs. */
  testsProgressJson?: string | null;
  prepareJson?: string | null;
  descriptionTxt: string | null;
  descriptionPrevTxt: string | null;
  finalVerifyJson: string | null;
  finalVmafJson: string | null;
  x264LogTail: string | null;
  x265LogTail: string | null;
  progressLog: string | null;
  progressLogTail: string | null;
  vspipeLogTail: string | null;
  rootFiles: string[];
  testFiles: string[];
  audioFiles: string[];
  subtitleFiles: string[];
  modified: number;
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface MuxPreflightInfo {
  check: CommandResult;
  diskFree: number | null;
}

export interface EngineJob {
  pid: number;
  name: string;
  kind: "film" | "encoder" | "vapoursynth" | string;
  action: "encode" | "queue" | "audio" | "mux" | "cll" | "" | string;
  dir: string;
  folder: string;
  cmd: string;
  /** Unix seconds. Set by `native_jobs`; `film.py jobs --json` does not send it. */
  startedAt?: number;
  /** Every thread of the process is suspended (Windows). Set by `native_jobs`. */
  suspended?: boolean;
  /** The process belongs to the configured tools or work folder. Set by `native_jobs`. */
  owned?: boolean;
}

/** A process returned by `native_jobs`; the optional EngineJob fields are always set. */
export interface NativeJob extends EngineJob {
  startedAt: number;
  suspended: boolean;
  owned: boolean;
}

export interface EngineInfo {
  path: string;
  commit: string;
  /** Since 0.9.8; null when the folder does not say. */
  version?: string | null;
  features: string[];
  python: string;
  /** The user's release groups and the tier each one stands for. */
  groups?: Record<string, "compact" | "transparent" | "any">;
}

export interface EngineStats {
  frames?: number;
  fps?: number;
  kbps?: number;
  avg_qp?: number;
  b_qp?: number;
  rc?: string;
}

/** The scenes the tests of a film are measured on. */
export interface TestSample {
  scenes: number;
  /** The number that was asked for; scenes that overlap are left out. */
  asked: number;
  /** Frames per scene. */
  length: number;
  /** 0 when unknown. */
  frames: number;
  /** The scenes that were looked for: dark, bright, detail/grain, flat. */
  kinds: string[];
  /** Cut before 0.9.5: one file, which can lose frames where the scenes meet. */
  joined: boolean;
}

export interface EngineFilmState {
  dir: string;
  folder: string;
  name: string;
  codec: string;
  tier: string;
  rc: "crf" | "2pass" | string;
  crf: number | null;
  bitrate: number | null;
  rc_label: string;
  preset: string | null;
  bake: boolean;
  hdr: boolean;
  dv: boolean;
  width: number | null;
  height: number | null;
  crop: number[] | null;
  info: {
    width: number | null;
    height: number | null;
    fps: string | null;
    frames: number | null;
  };
  created: string | null;
  audio: { total: number; needed: number; done: number };
  tests: { logs: string[]; vmaf?: string[]; has_results: boolean; at?: string | null; sample?: TestSample | null; quick?: QuickCompare | null };
  /** Bitrate of the source video track, in kb/s. Feature `test_sample`. */
  source_kbps?: number | null;
  /** encoder_defaults.json over the built-in values; missing from older engines. */
  default_tune?: Record<string, string | number>;
  /** When the user last chose the CRF or bitrate. Feature `rate_set`. */
  rate_set?: string | null;
  encode: {
    running: boolean;
    started: string | null;
    finished: string | null;
    stats: EngineStats | null;
    video_ready: boolean;
    /** Why a finished stream cannot be used; missing from older engines. */
    error?: string | null;
    final: boolean;
  };
  checklist: Record<string, boolean>;
  rows: { key: string; done: boolean; label: string }[];
  next: string;
  next_key: string;
  warnings: string[];
  final_freshness?: FinalFreshness;
  /** The final .mkv under a name given outside enKode. Feature `rename`. */
  moved_final?: string | null;
  updated_ts: number;
  job: EngineJob | null;
  compare?: { baked?: boolean; extra?: string[]; labels?: boolean } | null;
  compare_history?: {
    at?: string;
    baked?: boolean;
    extra?: string[];
    labels?: boolean;
  }[] | null;
}

export interface FinalFreshness {
  final_exists: boolean;
  video_key: string;
  encoded_key?: string | null;
  video_stale?: boolean | null;
  mux_key: string;
  mux_key_saved?: string | null;
  mux_stale?: boolean | null;
  mux_at?: string | null;
  verify_present: boolean;
  verify_ok?: boolean | null;
  verify_errors?: number | null;
  verify_warnings?: number | null;
  verify_stale?: boolean | null;
  vmaf_present?: boolean;
  vmaf_stale?: boolean | null;
}

/** A film folder the engine cannot read. */
export interface BrokenFilm {
  dir: string;
  folder: string;
  error: string;
}

export interface EngineStatePayload {
  schema: number;
  engine: EngineInfo;
  running: EngineJob[];
  films: EngineFilmState[];
  /** Folders whose film.json cannot be read; missing from older engines. */
  broken?: BrokenFilm[];
}

export interface EngineJobsPayload {
  schema: number;
  jobs: EngineJob[];
}

export interface ActionStart {
  pid: number;
  logPath: string;
  exitPath: string;
  /** Unix seconds; pass it back to pauseJob/resumeJob/stopJob. */
  startedAt?: number;
}

export interface QueueInfo {
  txt: string | null;
  logTail: string | null;
  paused: boolean;
}

export interface ChapterFiles {
  xml: string | null;
  qpfile: string | null;
}

export interface TrackerFiles {
  tracker: string | null;
  releases: string | null;
}

export interface VsviewUpload {
  url: string;
  filmDirs: string[];
  /** The upload came from the Reupscaled Downscale proof script, not an ordinary comparison. */
  proof?: string | null;
}

export interface FilmPollStamps {
  stateStamp: string;
  bundleStamp: string;
}

/** One row of `filmPollStampsMany`; the stamps are null when `error` is set. */
export interface FilmPollStampsEntry {
  filmDir: string;
  stateStamp: string | null;
  bundleStamp: string | null;
  error: string | null;
}

/** Bytes on disk by class. The classes add up to `totalBytes`. */
export interface FolderSizes {
  filmDir: string;
  totalBytes: number;
  /** `<folder>.mkv` */
  finalBytes: number;
  /** Encoder and Dolby Vision intermediates (video.264, video.hevc, bl.hevc, ...). */
  videoBytes: number;
  /** `tests\*.mkv/.264/.hevc/.y4m` */
  testBytes: number;
  /** Everything under `audio\` */
  audioBytes: number;
  /** Everything under `old_*\` */
  oldBytes: number;
  otherBytes: number;
  error: string | null;
}

export const IS_DESKTOP = isTauri();

export async function detectEnvironment(): Promise<EnvironmentInfo> {
  return invoke<EnvironmentInfo>("detect_environment");
}

export async function listFilms(workDir: string): Promise<FilmFolder[]> {
  return invoke<FilmFolder[]>("list_films", { workDir });
}

export async function readFilmBundle(filmDir: string): Promise<FilmBundle> {
  return invoke<FilmBundle>("read_film_bundle", { filmDir });
}

export async function filmPollStamps(filmDir: string): Promise<FilmPollStamps> {
  return invoke<FilmPollStamps>("film_poll_stamps", { filmDir });
}

/** Same stamps as `filmPollStamps`, one row per requested film, in request order. */
export async function filmPollStampsMany(filmDirs: string[]): Promise<FilmPollStampsEntry[]> {
  return invoke<FilmPollStampsEntry[]>("film_poll_stamps_many", { filmDirs });
}

/** Read-only folder sizes, one row per requested film, in request order. */
export async function folderSizes(filmDirs: string[]): Promise<FolderSizes[]> {
  return invoke<FolderSizes[]>("folder_sizes", { filmDirs });
}

export async function readQueue(workDir: string): Promise<QueueInfo> {
  return invoke<QueueInfo>("read_queue", { workDir });
}

export async function readChapterFiles(filmDir: string): Promise<ChapterFiles> {
  return invoke<ChapterFiles>("read_chapter_files", { filmDir });
}

export async function writeChapterFiles(
  filmDir: string,
  chaptersXml: string,
  qpfile: string,
): Promise<void> {
  return invoke<void>("write_chapter_files", { filmDir, chaptersXml, qpfile });
}

export async function extractChaptersXml(toolsDir: string, source: string): Promise<string> {
  return invoke<string>("extract_chapters_xml", { toolsDir, source });
}

export async function readTrackerFiles(workDir: string): Promise<TrackerFiles> {
  return invoke<TrackerFiles>("read_tracker_files", { workDir });
}

export async function writeTrackerFile(workDir: string, content: string): Promise<void> {
  return invoke<void>("write_tracker_file", { workDir, content });
}

export async function writeFilmDescription(filmDir: string, content: string): Promise<void> {
  return invoke<void>("write_film_description", { filmDir, content });
}

export async function scanVsviewUploads(films: string[]): Promise<VsviewUpload[]> {
  return invoke<VsviewUpload[]>("scan_vsview_uploads", { films });
}

export async function addSlowpicsLink(
  python: string,
  filmPy: string,
  filmDir: string,
  url: string,
): Promise<void> {
  return invoke<void>("add_slowpics_link", { python, filmPy, filmDir, url });
}

export async function addProofLink(
  python: string,
  filmPy: string,
  filmDir: string,
  url: string,
  kind: string,
): Promise<void> {
  return invoke<void>("add_proof_link", { python, filmPy, filmDir, url, kind });
}

export async function readImageData(path: string): Promise<string> {
  return invoke<string>("read_image_data", { path });
}

export interface JobNotification {
  title: string;
  body: string;
  filmId: string;
  filmTitle: string;
  label: string;
  logPath: string;
  ok: boolean;
}

export async function notifyJob(notification: JobNotification): Promise<void> {
  await invoke("notify_job", { ...notification });
}

export async function readFilmState(
  python: string,
  filmPy: string,
  filmDir?: string,
  noJobs = false,
): Promise<CommandResult> {
  return invoke<CommandResult>("film_state", {
    python,
    filmPy,
    filmDir: filmDir ?? null,
    noJobs,
  });
}

/** Pass `filmPy` so jobs of the configured engine are marked `owned`. */
export async function readEngineJobs(workDir: string, filmPy?: string): Promise<NativeJob[]> {
  return invoke<NativeJob[]>("native_jobs", { workDir, filmPy: filmPy ?? null });
}

/** Fresh `film.py jobs --json` result. Used when deciding whether Exit can quit immediately. */
export async function readFilmJobs(python: string, filmPy: string): Promise<EngineJob[]> {
  const result = await invoke<CommandResult>("film_jobs", { python, filmPy });
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().slice(0, 600);
    throw new Error(
      `film.py jobs --json failed (code ${result.code ?? "?"})${detail ? `: ${detail}` : ""}`,
    );
  }
  let payload: EngineJobsPayload;
  try {
    payload = JSON.parse(result.stdout) as EngineJobsPayload;
  } catch {
    throw new Error("film.py jobs --json returned invalid JSON.");
  }
  if (payload?.schema !== 1 || !Array.isArray(payload.jobs)) {
    throw new Error("film.py jobs --json returned an unexpected schema.");
  }
  return payload.jobs;
}

export async function readMuxPreflight(
  python: string,
  filmPy: string,
  filmDir: string,
): Promise<MuxPreflightInfo> {
  return invoke<MuxPreflightInfo>("film_mux_preflight", { python, filmPy, filmDir });
}

export async function readAudioDefaults(
  python: string,
  filmPy: string,
): Promise<CommandResult> {
  return invoke<CommandResult>("film_audio_defaults", { python, filmPy, setJson: null });
}

export async function writeAudioDefaults(
  python: string,
  filmPy: string,
  setJson: string,
): Promise<CommandResult> {
  return invoke<CommandResult>("film_audio_defaults", { python, filmPy, setJson });
}

export interface FilmJsonOptions {
  /** Sent as a temporary file wherever `args` holds `@payload`. */
  payload?: string;
  /** Exit codes whose JSON output is still valid (partial success). */
  okCodes?: number[];
}

/**
 * Run a short engine command (`describe`, `suggest-names`, `copy-settings`,
 * `queue list|retry|dismiss`, `set`), wait for it and return what it printed.
 */
export async function runFilmCommand(
  python: string,
  filmPy: string,
  args: string[],
  { payload, okCodes = [0] }: FilmJsonOptions = {},
): Promise<string> {
  const result = await invoke<CommandResult>("film_query", {
    python,
    filmPy,
    args,
    payload: payload ?? null,
  });
  if (result.code === null || !okCodes.includes(result.code)) {
    const detail = (result.stderr || result.stdout || "").trim().slice(-600);
    throw new Error(detail || `film.py ${args[0]} failed (code ${result.code ?? "?"}).`);
  }
  return result.stdout;
}

/** runFilmCommand for the commands that print JSON. */
export async function runFilmJson<T>(
  python: string,
  filmPy: string,
  args: string[],
  options: FilmJsonOptions = {},
): Promise<T> {
  const stdout = await runFilmCommand(python, filmPy, args, options);
  try {
    return JSON.parse(stdout) as T;
  } catch {
    throw new Error(`film.py ${args[0]} returned invalid JSON.`);
  }
}

/**
 * Run a long query (`subs-check`, `subs-fix`, `subs-brief`) in its own process.
 * `taskId` is chosen by the caller so `cancelFilmQuery` can stop it later.
 */
export async function runFilmJsonCancellable<T>(
  python: string,
  filmPy: string,
  args: string[],
  taskId: string,
): Promise<T> {
  const result = await invoke<CommandResult>("film_query_cancellable", {
    python,
    filmPy,
    args,
    taskId,
  });
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout || "").trim().slice(-600);
    throw new Error(detail || `film.py ${args[0]} failed (code ${result.code ?? "?"}).`);
  }
  try {
    return JSON.parse(result.stdout) as T;
  } catch {
    throw new Error(`film.py ${args[0]} returned invalid JSON.`);
  }
}

/** Stop a query started by `runFilmJsonCancellable`; false if it already ended. */
export async function cancelFilmQuery(taskId: string): Promise<boolean> {
  return invoke<boolean>("cancel_film_query", { taskId });
}

export interface ToolProbeRequest {
  id: string;
  path: string;
  args?: string[];
}

export interface ToolProbeResult {
  id: string;
  path: string;
  exists: boolean;
  isFile: boolean;
  isDir: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
}

export async function probeTools(probes: ToolProbeRequest[]): Promise<ToolProbeResult[]> {
  return invoke<ToolProbeResult[]>("probe_tools", { probes });
}

export interface ToolInstallRequest {
  id: string;
  url: string;
  assetName: string;
  destination: string;
  fileName: string;
  archive: boolean;
  pathSuffix?: string;
  extraFiles?: {
    fileName: string;
    pathSuffix?: string;
    relativeDestination: string;
  }[];
  sha256?: string;
  /** Arguments the installed program must accept, or the old one comes back. */
  testArgs?: string[];
}

/** Keeps jobs from starting while tools are replaced; an error when one runs now. */
export async function beginToolUpdate(filmPy: string, workDir: string): Promise<void> {
  await invoke("begin_tool_update", { filmPy, workDir });
}

export async function endToolUpdate(): Promise<void> {
  await invoke("end_tool_update");
}

/** Swaps each tool with the version the last update replaced. */
export async function restoreToolFiles(paths: string[]): Promise<void> {
  await invoke("restore_tool_files", { paths });
}

export async function installToolAsset(request: ToolInstallRequest): Promise<string> {
  return invoke<string>("install_tool_asset", { request });
}

export async function writeToolPaths(filmPy: string, content: string): Promise<string> {
  return invoke<string>("write_tool_paths", { filmPy, content });
}

export async function updatePipTool(
  python: string,
  packageName: string,
  config?: string,
  /** Exactly this version; the newest without it. */
  version?: string,
): Promise<string> {
  return invoke<string>("update_pip_tool", { python, package: packageName, config, version });
}

export async function httpGetJson(url: string): Promise<string> {
  return invoke<string>("http_get_json", { url });
}

export async function readItsubdlTmdbKey(): Promise<string | null> {
  return invoke<string | null>("read_itsubdl_tmdb_key");
}

export async function readLocalTvdbKey(): Promise<string | null> {
  return invoke<string | null>("read_local_tvdb_key");
}

export async function openFolder(path: string): Promise<void> {
  await invoke("open_folder", { path });
}

export interface VsviewLoad {
  /** With `/` separators. */
  path: string;
  status: "loading" | "ready" | "failed";
  /** Which video is being indexed, from 1; 0 before the first. */
  file: number;
  percent: number | null;
}

/** The newest load of a VSView started at `since` or later; null until it has begun. */
export async function readVsviewLoad(since: number): Promise<VsviewLoad | null> {
  return invoke<VsviewLoad | null>("vsview_load", { since });
}

/** For a problem report. Home, user and host are only used to take them out. */
export async function systemInfo(): Promise<SystemInfo> {
  return invoke<SystemInfo>("system_info");
}

export interface SetupInfo {
  /** Version of the engine that came with this app; null in a build without it. */
  bundled: string | null;
  /** Version of a tools folder made by the setup; null for a Git checkout. */
  installed: string | null;
  suggested: string;
}

export async function setupInfo(toolsDir: string): Promise<SetupInfo> {
  return invoke<SetupInfo>("setup_info", { toolsDir });
}

export async function startSetup(request: {
  base: string;
  group: string;
  dee: string;
  engineOnly: boolean;
}): Promise<ActionStart> {
  return invoke<ActionStart>("start_setup", request);
}

/** tool_paths.json as the setup wrote it. */
export async function readSetupPaths(base: string): Promise<string> {
  return invoke<string>("read_setup_paths", { base });
}

export async function openVsView(vsview: string, script: string): Promise<void> {
  await invoke("open_vsview", { vsview, script });
}

export interface SourceCompareFile {
  path: string;
  label: string;
  offset: number;
}

export interface SourceCompareRequest {
  toolsDir: string;
  python: string;
  files: SourceCompareFile[];
  crop: string;
  burnLabels: boolean;
  tonemap: boolean;
  interleave: boolean;
}

export interface SourceCompareStart {
  pid: number;
  logPath: string;
  exitPath: string;
  scriptPath: string;
  /** Unix seconds; pass it back to stopJob. */
  startedAt?: number;
}

export async function startSourceCompare(
  request: SourceCompareRequest,
): Promise<SourceCompareStart> {
  return invoke<SourceCompareStart>("start_source_compare", { request });
}

export interface SourceOffsetResult {
  offset: number | null;
  confidence: number;
  message: string;
}

export async function findSourceOffset(
  python: string,
  plugin: string,
  source: string,
  other: string,
): Promise<SourceOffsetResult> {
  return invoke<SourceOffsetResult>("find_source_offset", {
    python,
    plugin,
    source,
    other,
  });
}

export async function startFilmAction(
  actionId: string,
  python: string,
  filmPy: string,
  filmDir: string,
  args: string[],
): Promise<ActionStart> {
  return invoke<ActionStart>("start_film_action", {
    actionId,
    python,
    filmPy,
    filmDir,
    args,
  });
}

export async function readActionLog(path: string, lines?: number): Promise<string | null> {
  return invoke<string | null>("read_action_log", { path, lines });
}

export async function readActionExit(path: string): Promise<string | null> {
  return invoke<string | null>("read_action_exit", { path });
}

/** A process found under the job but left alone because it is not provably a child of it. */
export interface SkippedProcess {
  pid: number;
  name: string;
  reason: string;
}

export interface JobControlResult {
  /** Processes now in the requested state, including those already in it. */
  count: number;
  skipped: SkippedProcess[];
}

/**
 * Pause, resume or stop a job with its children. When `startedAt` is given and
 * the PID now belongs to another process, rejects with a `PID_REUSED` error.
 */
export async function controlJob(
  action: "pause" | "resume" | "stop",
  pid: number,
  startedAt?: number,
): Promise<JobControlResult> {
  return invoke<JobControlResult>(`${action}_job`, { pid, startedAt: startedAt ?? null });
}

export function isPidReusedError(caught: unknown): boolean {
  const text = caught instanceof Error ? caught.message : String(caught);
  return text.startsWith("PID_REUSED");
}

export async function stopJob(pid: number, startedAt?: number): Promise<void> {
  await controlJob("stop", pid, startedAt);
}

export async function pauseJob(pid: number, startedAt?: number): Promise<number> {
  return (await controlJob("pause", pid, startedAt)).count;
}

export async function resumeJob(pid: number, startedAt?: number): Promise<number> {
  return (await controlJob("resume", pid, startedAt)).count;
}

export async function quitApp(): Promise<void> {
  await invoke("quit_app");
}

/**
 * Call as soon as `tray-exit-requested` or `window-close-requested` arrives.
 * Without it the shell assumes the page is stuck and shows a native exit dialog
 * after about 3 seconds.
 */
export async function ackTrayExit(): Promise<void> {
  await invoke("ack_tray_exit");
}

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string | null;
  releaseTag: string | null;
  assetName: string | null;
  assetSize: number | null;
  publishedAt: string | null;
  notes: string | null;
  source: string | null;
}

export interface AppUpdateDownload {
  path: string;
  version: string;
  assetName: string;
}

export async function checkAppUpdate(): Promise<AppUpdateInfo> {
  return invoke<AppUpdateInfo>("check_app_update");
}

export async function downloadAppUpdate(): Promise<AppUpdateDownload> {
  return invoke<AppUpdateDownload>("download_app_update");
}

export async function installAppUpdate(installerPath: string): Promise<void> {
  await invoke("install_app_update", { installerPath });
}
