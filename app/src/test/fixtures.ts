import type {
  EngineFilmState,
  EngineJob,
  FilmBundle,
  FilmFolder,
} from "../lib/bridge";

export const WORK_DIR = "E:\\work";
export const FILM_PY = "E:\\tools\\film.py";
export const PYTHON = "C:\\Python\\python.exe";
export const VSVIEW = "C:\\vsview\\vsview.exe";

export const CHAPTERS_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<Chapters><EditionEntry><ChapterAtom>",
  "<ChapterUID>1</ChapterUID>",
  "<ChapterTimeStart>00:00:00.000000000</ChapterTimeStart>",
  "<ChapterDisplay><ChapterString>Chapter 1</ChapterString><ChapterLanguage>eng</ChapterLanguage></ChapterDisplay>",
  "</ChapterAtom></EditionEntry></Chapters>",
].join("\n");

export interface FakeFilm {
  folder: FilmFolder;
  bundle: FilmBundle;
  state: EngineFilmState;
}

export interface FakeFilmOptions {
  /** Release folder name, for example "Alpha.Film.2001.1080p.BluRay.x264-Clear". */
  folder: string;
  modified?: number;
  nextKey?: string;
  bundle?: Partial<FilmBundle>;
  state?: Partial<EngineFilmState>;
}

export function filmPath(folder: string): string {
  return `${WORK_DIR}\\${folder}`;
}

function filmJson(folder: string): string {
  return JSON.stringify({
    name: folder,
    source: `F:\\remux\\${folder}.mkv`,
    codec: "x264",
    tier: "transparent",
    created: "2026-12-19 22:39",
    video: {
      crop: [0, 0, 20, 20],
      width: 1920,
      height: 1040,
      resize: "Spline36",
      rc: "crf",
      crf: 20,
      preset: "veryslow",
      bake: false,
      hdr: false,
      dv: false,
      max_cll: "",
      dither: "error_diffusion",
      tune: {
        "aq-mode": 3,
        "aq-strength": 0.8,
        "psy-rd": "1.0:0.0",
        ipratio: 1.3,
        pbratio: 1.2,
        bframes: 12,
        ref: 5,
      },
      filters: { edges: [] },
    },
    info: { width: 1920, height: 1080, fps: "24/1", frames: 164889 },
    audio: [
      {
        track: 0,
        stream: 1,
        lang: "eng",
        title: "",
        src: "DTS-HD MA",
        label: "5.1",
        channels: 6,
        commentary: false,
        default: true,
        bits: 24,
        action: "DD+ 5.1 1024",
        engine: "deew",
        fmt: "ddp",
        bitrate: 1024,
        downmix: "",
        suffix: "DDP5.1",
        file: "audio/01.ec3",
        mkv_name: "Original Mix",
        desc: "eng / DD+ 5.1",
        done: true,
      },
    ],
    subs: [
      {
        file: "subs/film.eng.srt",
        lang: "en",
        name: "English",
        default: true,
        forced: false,
        enabled: true,
        codec: "subrip",
      },
    ],
    tags: { imdb: "tt1234567", tmdb: "movie/42" },
  });
}

/** A film with a finished video and audio, so mux/audio/final commands are enabled. */
export function makeFilm({ folder, modified = 1_797_712_814_000, nextKey = "encode", bundle, state }: FakeFilmOptions): FakeFilm {
  const path = filmPath(folder);
  return {
    folder: { folder, path, modified },
    bundle: {
      filmJson: filmJson(folder),
      planTxt: null,
      encodeJson: null,
      testsResultTxt: null,
      testsVariantsJson: null,
      testsCrfPointsJson: null,
      testsChecksJson: null,
      descriptionTxt: null,
      descriptionPrevTxt: null,
      finalVerifyJson: null,
      finalVmafJson: null,
      x264LogTail: null,
      x265LogTail: null,
      progressLog: null,
      progressLogTail: null,
      vspipeLogTail: null,
      rootFiles: ["chapters.xml", "film.json", "plan.txt", "video.vpy"],
      testFiles: [],
      audioFiles: ["01.ec3"],
      subtitleFiles: ["film.eng.srt"],
      modified,
      ...bundle,
    },
    state: {
      dir: path,
      folder,
      name: folder,
      codec: "x264",
      tier: "transparent",
      rc: "crf",
      crf: 20,
      bitrate: null,
      rc_label: "CRF 20",
      preset: "veryslow",
      bake: false,
      hdr: false,
      dv: false,
      width: 1920,
      height: 1040,
      crop: [0, 0, 20, 20],
      info: { width: 1920, height: 1080, fps: "24/1", frames: 164889 },
      created: "2026-12-19 22:39",
      audio: { total: 1, needed: 1, done: 1 },
      tests: { logs: [], vmaf: [], has_results: false },
      encode: {
        running: false,
        started: null,
        finished: null,
        stats: null,
        video_ready: true,
        final: false,
      },
      checklist: { new: true, edges: true, test: true, encode: false },
      rows: [
        { key: "new", done: true, label: "new (film.json, video.vpy)" },
        { key: "encode", done: false, label: "encode" },
      ],
      next: `film ${nextKey}`,
      next_key: nextKey,
      warnings: [],
      updated_ts: 1_797_712_814,
      job: null,
      ...state,
    },
  };
}

export const ALPHA = "Alpha.Film.2001.1080p.BluRay.x264-Clear";
export const BETA = "Beta.Film.2002.1080p.BluRay.x264-Clear";
export const GAMMA = "Gamma.Film.2003.1080p.BluRay.x264-Clear";

/** Alpha is the newest folder, so it sorts first and is selected at launch. */
export function defaultFilms(): FakeFilm[] {
  return [
    makeFilm({ folder: ALPHA, modified: 1_797_712_814_000 }),
    makeFilm({ folder: BETA, modified: 1_797_612_814_000 }),
  ];
}

export function engineJob(overrides: Partial<EngineJob> = {}): EngineJob {
  return {
    pid: 9001,
    name: "python.exe",
    kind: "film",
    action: "encode",
    dir: "",
    folder: "",
    cmd: `python ${FILM_PY} encode`,
    ...overrides,
  };
}

export function queueRunnerJob(overrides: Partial<EngineJob> = {}): EngineJob {
  return engineJob({
    pid: 7001,
    action: "queue",
    cmd: `${PYTHON} ${FILM_PY} queue run --steps encode`,
    ...overrides,
  });
}
