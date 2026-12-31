import type * as Bridge from "../lib/bridge";
import type { EngineJob, JobNotification, QueueInfo, SourceCompareRequest } from "../lib/bridge";
import { CHAPTERS_XML, defaultFilms, FILM_PY, PYTHON, VSVIEW, WORK_DIR, type FakeFilm } from "./fixtures";

/** One `film.py …` invocation started by the app. Set `exit` to finish it. */
export interface FakeAction {
  id: string;
  python: string;
  filmPy: string;
  cwd: string;
  args: string[];
  pid: number;
  logPath: string;
  exitPath: string;
  exit: string | null;
}

interface FakeWorkspace {
  films: FakeFilm[];
  jobs: EngineJob[];
  queue: QueueInfo;
  actions: FakeAction[];
  logs: Record<string, string>;
  /** Extra exit files, for jobs started in an earlier app session. */
  exits: Record<string, string>;
  /** Decides whether a new action finishes at once; null keeps it running. */
  exitFor: (args: string[]) => string | null;
  /** Called after an action is recorded, to change the workspace like film.py would. */
  onStart: (action: FakeAction) => void;
  /** null: everything the app requires. */
  engineFeatures: string[] | null;
  preflight: Bridge.MuxPreflightInfo;
  tracker: Bridge.TrackerFiles;
  chapters: Bridge.ChapterFiles;
  startError: unknown;
  /** When set, startFilmAction waits for it: the time a real process takes to start. */
  startGate: Promise<void> | null;
  /** Makes state --json fail. */
  stateError: unknown;
  /** Folder paths whose bundle cannot be read. */
  unreadable: Set<string>;
  broken: { dir: string; folder: string; error: string }[];
  /** Calls of the full state --json. */
  fullLoads: number;
  /** When set, the full state --json waits for it. */
  stateGate: Promise<void> | null;
  stamps: Record<string, string>;
  /** Short JSON commands (film_query), newest last. */
  queries: string[][];
  /** Task ids the UI asked to stop while a cancellable query was running. */
  queryCancels: string[];
  sizes: Record<string, Partial<Bridge.FolderSizes>>;
  /** Answers a film_query; undefined falls back to {}. */
  answer: (args: string[]) => unknown;
  pauseError: unknown;
  /** Every pause, resume and stop with the process start it was given. */
  controls: { action: string; pid: number; startedAt?: number }[];
  jobsError: unknown;
  /** Makes the tool probe of Settings fail. */
  probeError: unknown;
  stopError: unknown;
  sourceCompareRequests: SourceCompareRequest[];
  stopped: number[];
  paused: number[];
  resumed: number[];
  openedFolders: string[];
  setup: Bridge.SetupInfo;
  setupRequests: Parameters<typeof Bridge.startSetup>[0][];
  setupPaths: string;
  /** Empty: a first start. */
  noPaths: boolean;
  openedVsView: string[];
  /** What the log of the newest VSView says. */
  vsviewLoad: Bridge.VsviewLoad | null;
  notifications: JobNotification[];
  descriptions: { filmDir: string; content: string }[];
  /** slow.pics links VSView reports. */
  uploads: Bridge.VsviewUpload[];
  savedLinks: string[];
  linkError: unknown;
  /** What `@payload` stood for, per engine query that had one. */
  payloads: string[];
  /** Installed tools: path -> what --version prints. */
  tools: Record<string, string>;
  http: (url: string) => string;
  installs: Bridge.ToolInstallRequest[];
  /** Called after an install, to change `tools`. */
  onInstall: (path: string) => void;
  /** "begin" and "end" of every time the tools were locked. */
  toolLock: string[];
  restored: string[][];
  onRestore: (paths: string[]) => void;
  /** [package, exact version] of every pip call. */
  pip: [string, string | undefined][];
  exitAcks: number;
  quits: number;
}

function freshWorkspace(): FakeWorkspace {
  return {
    films: defaultFilms(),
    jobs: [],
    queue: { txt: null, logTail: null, paused: false },
    actions: [],
    logs: {},
    exits: {},
    exitFor: () => null,
    onStart: () => {},
    engineFeatures: null,
    preflight: { check: { code: 0, stdout: "", stderr: "" }, diskFree: 500 * 1024 ** 3 },
    tracker: { tracker: null, releases: null },
    chapters: { xml: CHAPTERS_XML, qpfile: "0 I -1\n" },
    startError: null,
    startGate: null,
    stateError: null,
    unreadable: new Set(),
    broken: [],
    fullLoads: 0,
    stateGate: null,
    stamps: {},
    queries: [],
    queryCancels: [],
    sizes: {},
    answer: () => undefined,
    pauseError: null,
    controls: [],
    jobsError: null,
    probeError: null,
    stopError: null,
    sourceCompareRequests: [],
    stopped: [],
    paused: [],
    resumed: [],
    openedFolders: [],
    setup: { bundled: null, installed: null, suggested: "C:\\Users\\me\\enKode" },
    setupRequests: [],
    setupPaths: "",
    noPaths: false,
    openedVsView: [],
    vsviewLoad: null,
    notifications: [],
    descriptions: [],
    uploads: [],
    savedLinks: [],
    linkError: null,
    payloads: [],
    tools: {},
    http: () => {
      throw new Error("offline");
    },
    installs: [],
    onInstall: () => {},
    toolLock: [],
    restored: [],
    onRestore: () => {},
    pip: [],
    exitAcks: 0,
    quits: 0,
  };
}

/** The current in-memory workspace. Tests read and change it directly. */
export const fake: FakeWorkspace = freshWorkspace();

/** Unix seconds, unlike the Date.now() values the app keeps. */
export const PROCESS_STARTED_AT = 1_797_980_000;

let nextPid = 1000;

export function resetFakeBridge(): void {
  Object.assign(fake, freshWorkspace());
  nextPid = 1000;
}

/** The newest action whose first args match, for example actionFor("queue", "add"). */
export function actionFor(...prefix: string[]): FakeAction | undefined {
  return [...fake.actions].reverse().find((action) =>
    prefix.every((value, index) => action.args[index] === value),
  );
}

/** Imported late: lib/engine itself imports the bridge this file replaces. */
async function requiredFeatures(): Promise<readonly string[]> {
  return (await import("../lib/engine")).REQUIRED_FEATURES;
}

function record(id: string, python: string, filmPy: string, cwd: string, args: string[]): FakeAction {
  nextPid += 1;
  const action: FakeAction = {
    id,
    python,
    filmPy,
    cwd,
    args,
    pid: nextPid,
    logPath: `E:\\logs\\${id}.log`,
    exitPath: `E:\\logs\\${id}.exit`,
    exit: fake.exitFor(args),
  };
  fake.actions.push(action);
  fake.onStart(action);
  return action;
}

/**
 * setup.ts spreads this over the real module. A bridge function missing here
 * therefore still exists, and rejects because there is no Tauri backend.
 */
export const fakeBridgeModule: Partial<typeof Bridge> = {
  IS_DESKTOP: true,
  detectEnvironment: async () => ({
    workDir: fake.noPaths ? "" : WORK_DIR,
    toolsDir: fake.noPaths ? "" : "E:\\tools",
    filmPy: fake.noPaths ? "" : FILM_PY,
    python: PYTHON,
    vsview: VSVIEW,
    platform: "windows",
    workExists: true,
    filmPyExists: true,
    pythonExists: true,
    vsviewExists: true,
  }),
  listFilms: async () => fake.films.map((film) => film.folder),
  readFilmBundle: async (filmDir) => {
    if (fake.unreadable.has(filmDir)) throw new Error(`Cannot read ${filmDir}`);
    const film = fake.films.find((item) => item.folder.path === filmDir);
    if (!film) throw new Error(`No fake film at ${filmDir}`);
    return film.bundle;
  },
  filmPollStamps: async (filmDir) => ({ stateStamp: "state", bundleStamp: fake.stamps[filmDir] ?? "bundle" }),
  filmPollStampsMany: async (filmDirs) =>
    filmDirs.map((filmDir) => ({
      filmDir,
      stateStamp: "state",
      bundleStamp: fake.stamps[filmDir] ?? "bundle",
      error: null,
    })),
  runFilmJson: async <T,>(_python: string, _filmPy: string, args: string[], options?: Bridge.FilmJsonOptions) => {
    fake.queries.push(args);
    if (options?.payload !== undefined) fake.payloads.push(options.payload);
    return (fake.answer(args) ?? {}) as T;
  },
  runFilmJsonCancellable: async <T,>(_python: string, _filmPy: string, args: string[], _taskId: string) => {
    fake.queries.push(args);
    return (await (fake.answer(args) ?? {})) as T;
  },
  cancelFilmQuery: async (taskId: string) => {
    fake.queryCancels.push(taskId);
    return true;
  },
  runFilmCommand: async (_python, _filmPy, args) => {
    fake.queries.push(args);
    const answer = fake.answer(args);
    return typeof answer === "string" ? answer : JSON.stringify(answer ?? {});
  },
  folderSizes: async (filmDirs) =>
    filmDirs.map((filmDir) => ({
      filmDir,
      totalBytes: 0,
      finalBytes: 0,
      videoBytes: 0,
      testBytes: 0,
      audioBytes: 0,
      oldBytes: 0,
      otherBytes: 0,
      error: null,
      ...fake.sizes[filmDir],
    })),
  readQueue: async () => ({ ...fake.queue }),
  readChapterFiles: async () => fake.chapters,
  writeChapterFiles: async () => {},
  readTrackerFiles: async () => fake.tracker,
  writeTrackerFile: async (_workDir, content) => {
    fake.tracker = { ...fake.tracker, tracker: content };
  },
  writeFilmDescription: async (filmDir, content) => {
    fake.descriptions.push({ filmDir, content });
  },
  scanVsviewUploads: async () => fake.uploads,
  addSlowpicsLink: async (_python, _filmPy, _filmDir, url) => {
    fake.savedLinks.push(url);
    if (fake.linkError) throw fake.linkError;
  },
  notifyJob: async (notification) => {
    fake.notifications.push(notification);
  },
  readFilmState: async (_python, _filmPy, filmDir) => {
    if (!filmDir) {
      fake.fullLoads += 1;
      if (fake.stateGate) await fake.stateGate;
    }
    if (fake.stateError) throw fake.stateError;
    return {
    code: 0,
    stdout: JSON.stringify({
      schema: 1,
      engine: { path: FILM_PY, commit: "abc1234", features: fake.engineFeatures ?? (await requiredFeatures()), python: "3.12" },
      running: [],
      films: fake.films
        .filter((film) => !filmDir || film.folder.path === filmDir)
        .map((film) => film.state),
      broken: filmDir ? [] : fake.broken,
    }),
    stderr: "",
    };
  },
  readEngineJobs: async () =>
    fake.jobs.map((job) => ({ startedAt: 0, suspended: false, owned: true, ...job })),
  readFilmJobs: async () => {
    if (fake.jobsError) throw fake.jobsError;
    return [...fake.jobs];
  },
  readMuxPreflight: async () => fake.preflight,
  probeTools: async (probes) => {
    if (fake.probeError) throw fake.probeError;
    return probes.map(({ id, path }) => ({
      id,
      path,
      exists: path in fake.tools,
      isFile: path in fake.tools,
      isDir: false,
      code: path in fake.tools ? 0 : null,
      stdout: fake.tools[path] ?? "",
      stderr: "",
    }));
  },
  httpGetJson: async (url) => fake.http(url),
  beginToolUpdate: async () => {
    if (fake.jobs.length) throw new Error("Wait until encode is finished: it uses these tools.");
    fake.toolLock.push("begin");
  },
  endToolUpdate: async () => {
    fake.toolLock.push("end");
  },
  installToolAsset: async (request) => {
    fake.installs.push(request);
    fake.onInstall(request.destination);
    return "installed";
  },
  restoreToolFiles: async (paths) => {
    fake.restored.push(paths);
    fake.onRestore(paths);
  },
  updatePipTool: async (_python, packageName, _config, version) => {
    fake.pip.push([packageName, version]);
    return "";
  },
  readItsubdlTmdbKey: async () => null,
  readLocalTvdbKey: async () => null,
  openFolder: async (path) => {
    fake.openedFolders.push(path);
  },
  systemInfo: async () => ({ os: "Windows 11 Pro (26100)", cpu: "Test CPU", memoryGb: 32, home: "C:\\Users\\maria", user: "maria", host: "MARIA-PC" }),
  setupInfo: async () => fake.setup,
  startSetup: async (request) => {
    fake.setupRequests.push(request);
    return record("setup", "powershell", "", "", ["setup"]);
  },
  readSetupPaths: async () => fake.setupPaths,
  readVsviewLoad: async () => fake.vsviewLoad,
  openVsView: async (_vsview, script) => {
    fake.openedVsView.push(script);
  },
  startSourceCompare: async (request) => {
    fake.sourceCompareRequests.push(request);
    const { pid, logPath, exitPath } = record("source-compare", request.python, "", "", ["source-compare"]);
    return {
      pid,
      logPath,
      exitPath,
      scriptPath: "E:\\logs\\compare.vpy",
      startedAt: PROCESS_STARTED_AT,
    };
  },
  startFilmAction: async (actionId, python, filmPy, filmDir, args) => {
    if (fake.startGate) await fake.startGate;
    if (fake.startError) throw fake.startError;
    const { pid, logPath, exitPath } = record(actionId, python, filmPy, filmDir, args);
    return { pid, logPath, exitPath, startedAt: PROCESS_STARTED_AT };
  },
  readActionLog: async (path) => fake.logs[path] ?? "",
  readActionExit: async (path) =>
    fake.actions.find((action) => action.exitPath === path)?.exit ?? fake.exits[path] ?? null,
  stopJob: async (pid, startedAt) => {
    fake.stopped.push(pid);
    fake.controls.push({ action: "stop", pid, startedAt });
    if (fake.stopError) throw fake.stopError;
  },
  pauseJob: async (pid, startedAt) => {
    if (fake.pauseError) throw fake.pauseError;
    fake.paused.push(pid);
    fake.controls.push({ action: "pause", pid, startedAt });
    return 2;
  },
  resumeJob: async (pid, startedAt) => {
    fake.resumed.push(pid);
    fake.controls.push({ action: "resume", pid, startedAt });
    return 2;
  },
  ackTrayExit: async () => {
    fake.exitAcks += 1;
  },
  quitApp: async () => {
    fake.quits += 1;
  },
};
