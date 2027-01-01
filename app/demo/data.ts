import type { EngineFilmState } from "../src/lib/bridge";
import { draftFromResult, noteSectionFor, type DescribeResult } from "../src/lib/description";
import { composeText } from "../src/lib/descriptionText";
import { REQUIRED_FEATURES } from "../src/lib/engine";
import { EMPTY_PARTS, joinReleaseName } from "../src/lib/releaseName";
import type { SyncReport } from "../src/lib/subtitleSync";
import { describeResult, FRAME } from "../src/test/describeFixture";
import { fake } from "../src/test/fakeBridge";
import { engineJob, filmPath, queueRunnerJob, type FakeFilm } from "../src/test/fixtures";
import { makeFilmWith } from "../src/test/testFilm";

/** Invented numbers on old public-domain films. Screenshots are taken at 20:30 on this day. */
const TODAY = "2026-12-23";
const GB = 1024 ** 3;

const GENERAL = "The.General.1926.1080p.BluRay.FLAC2.0.x264-Clear";
const NOSFERATU = "Nosferatu.1922.1080p.BluRay.FLAC2.0.x264-Clear";
const LIVING_DEAD = "Night.of.the.Living.Dead.1968.2160p.UHD.BluRay.HDR10.FLAC1.0.x265-Clear";
const CHARADE = "Charade.1963.1080p.BluRay.FLAC2.0.x264-Small";
const FRIDAY = "His.Girl.Friday.1940.1080p.BluRay.FLAC1.0.x264-Clear";
const DETOUR = "Detour.1945.1080p.BluRay.FLAC1.0.x264-Clear";
const SOULS = "Carnival.of.Souls.1962.2160p.UHD.BluRay.HDR10.FLAC1.0.x265-Clear";
const GODFREY = "My.Man.Godfrey.1936.1080p.BluRay.FLAC1.0.x264-Small";
const EPISODES = [1, 2, 3].map((n) => `Sherlock.Holmes.1954.S01E0${n}.1080p.BluRay.FLAC1.0.x264-Clear`);

const ROWS: [key: string, label: string][] = [
  ["new", "new (film.json, video.vpy, qpfile)"],
  ["edges", "edges (dirty lines)"],
  ["test", "test (6 logs in tests\\)"],
  ["encode", "encode"],
  ["audio", "audio (1/1 tracks)"],
  ["mux", "mux"],
  ["tags", "tags (IMDb/TMDb)"],
  ["compare", "compare (compare.vpy)"],
  ["descriere", "description (descriere.txt)"],
];

/** The checklist with everything before `next` done. */
function upTo(next: string): Partial<EngineFilmState> {
  const at = ROWS.findIndex(([key]) => key === next);
  const done = (index: number) => at < 0 || index < at;
  return {
    checklist: Object.fromEntries(ROWS.map(([key], index) => [key, done(index)])),
    rows: ROWS.map(([key, label], index) => ({ key, label, done: done(index) })),
    next: at < 0 ? "" : `film ${next}`,
    next_key: at < 0 ? "done" : next,
  };
}

type Point = [crf: number, kbps: number, qpI: number, qpP: number, qpB: number, vmaf: number, low5: number];

/** tests\rezultate.txt and tests\crf_points.json, as `film test` writes them. */
function tests(points: Point[], recommended: number, full: number, source: number, variant?: Point & { length: 7 }) {
  const row = ([crf, kbps, i, p, b, vmaf, low]: Point, name = `crf_${crf}`) =>
    `${name.padEnd(24)}${String(kbps).padStart(9)}  ${i}  ${p}  ${b}  ${(kbps / 1000 / b).toFixed(2)}  ${vmaf}  ${low}`;
  return {
    testsResultTxt: [
      "---- tests (film test) ----",
      "test                        kb/s   QP I   QP P   QP B    ratio    VMAF  5% low",
      ...points.map((point) => row(point)),
      ...(variant ? [row(variant, `crf_${variant[0]}_aq085 *`)] : []),
      "",
      "WHICH CRF TO USE:",
      `  recommended by tests : CRF ${recommended}  -> for the full film ~${full} kb/s, QP B ~21.6, ratio ~1.00`,
    ].join("\n"),
    testsCrfPointsJson: JSON.stringify({
      codec: "x264",
      date: TODAY,
      src_kbps: source,
      recommended,
      geometry: "1920x1080",
      points: points.map(([crf, kbps, , , b]) => [crf, kbps, b]),
    }),
    testsVariantsJson: JSON.stringify(variant ? { [`crf_${variant[0]}_aq085`]: ["aq-strength=0.85"] } : {}),
  };
}

const audio = (channels: string, src: string, done: boolean, name = "Original Mix") => ({
  track: 0,
  stream: 1,
  lang: "eng",
  title: "",
  src,
  label: channels,
  channels: channels === "1.0" ? 1 : 2,
  commentary: false,
  default: true,
  bits: 24,
  action: "FLAC 16-bit with dither (source is 24-bit)",
  engine: "flac",
  fmt: "flac",
  bitrate: 0,
  downmix: "",
  suffix: `FLAC${channels}`,
  file: done ? "audio/01.flac" : "",
  mkv_name: name,
  desc: `eng / FLAC ${channels} / ${name}`,
  done,
});
const commentary = (done: boolean) => ({
  ...audio("2.0", "AC-3", done, "Commentary by a film historian"),
  track: 1,
  stream: 2,
  bits: 16,
  commentary: true,
  default: false,
  action: "AAC 128",
  engine: "deew",
  fmt: "aac",
  bitrate: 128,
  suffix: "",
  file: done ? "audio/02.m4a" : "",
});
const sub = (lang: string, name: string, tag: string, extra: object = {}) => ({
  file: `subs/film.${tag}.srt`,
  lang,
  name,
  default: name === "English",
  forced: false,
  enabled: true,
  codec: "subrip",
  ...extra,
});
const SUBS = [
  sub("eng", "English", "en"),
  sub("eng", "English SDH", "en.sdh"),
  sub("fre", "French", "iT.WEB.fr"),
  sub("ger", "German", "NF.WEB.de"),
  sub("pt-BR", "Portuguese (Brazil)", "MUBI.WEB.pt-BR"),
  sub("rum", "Romanian", "1922.1080p.BluRay.x264-FAN.ro", { origin: "subs.ro" }),
  sub("es-419", "Spanish (Latin America)", "AMZN.WEB.es-419"),
  { src_id: 5, codec: "PGS", lang: "eng", name: "English (PGS)", default: false, forced: false, enabled: false },
];
const subFiles = SUBS.flatMap((track) => ("file" in track ? [track.file.replace("subs/", "")] : []));

const QUICK_TUNE = { "aq-mode": 3, "aq-strength": 0.8, "psy-rd": "1.0:0.0", ipratio: 1.3, pbratio: 1.2, bframes: 8, ref: 4 };
const QUICK = {
  crf: 18.3,
  seconds: 63,
  at: null,
  base: { crf: 18.3, kbps: 21_640, vmaf: 95.02, detail: 93.4 },
  rows: [
    { name: "aq0.7", file: "v_aq0.7.mkv", changes: ["aq-strength=0.7"], crf: 18.1, kbps: 21_500, vmaf: 95.2, detail: 93.5, tune: { ...QUICK_TUNE, "aq-strength": 0.7 }, against: { bits: -4.2, vmaf: 0.19, detail: 0.1 } },
    { name: "psy1.1", file: "v_psy1.1.mkv", changes: ["psy-rd=1.1:0.0"], crf: 18.4, kbps: 21_700, vmaf: 94.86, detail: 94.2, tune: { ...QUICK_TUNE, "psy-rd": "1.1:0.0" }, against: { bits: 2.1, vmaf: -0.16, detail: 0.8 } },
    { name: "ip1.25", file: "v_ip1.25.mkv", changes: ["ipratio=1.25", "pbratio=1.15"], crf: 18.6, kbps: 21_600, vmaf: 95.05, detail: 93.3, tune: { ...QUICK_TUNE, ipratio: 1.25, pbratio: 1.15 }, against: { bits: 6.3, vmaf: 0.03, detail: -0.1 } },
  ],
  scenes: [],
  current: true,
  vsview: true,
};
const SAMPLE = {
  scenes: 30,
  asked: 30,
  length: 250,
  frames: 7500,
  kinds: ["dark", "bright", "detail/grain", "flat (easy, banding risk)"],
  joined: false,
};
const HOURS = 3_600_000;
const at = (time: string) => new Date(`${TODAY}T${time}`).getTime();
const info = (frames: number, width = 1920, height = 1080) => ({ width, height, fps: "24000/1001", frames });

interface Options {
  folder: string;
  modified: number;
  next: string;
  crf: number;
  frames: number;
  json?: Record<string, unknown>;
  bundle?: Partial<FakeFilm["bundle"]>;
  state?: Partial<EngineFilmState>;
}

function film({ folder, modified, next, crf, frames, json, bundle, state }: Options): FakeFilm {
  const before = (key: string) => {
    const order = ROWS.map(([name]) => name);
    return next === "done" || order.indexOf(next) > order.indexOf(key);
  };
  const tracks = (json?.audio as { done: boolean }[] | undefined)?.length ?? 1;
  const made = makeFilmWith(
    {
      folder,
      modified,
      nextKey: next,
      bundle: { subtitleFiles: subFiles, audioFiles: before("audio") ? ["01.flac", "02.m4a"] : [], ...bundle },
      state: {
        crf,
        rc_label: `CRF ${crf}`,
        height: 1080,
        source_kbps: 33_200,
        crop: [0, 0, 0, 0],
        info: info(frames),
        audio: { total: tracks, needed: tracks, done: before("audio") ? tracks : 0 },
        tests: { logs: ["crf_18.log", "crf_19.log", "crf_20.log"], vmaf: ["crf_18.vmaf.json"], has_results: true, at: `${TODAY} 16:10:00`, sample: SAMPLE, quick: QUICK },
        rate_set: before("test") ? `${TODAY} 17:00:00` : null,
        ...upTo(next),
        ...state,
        encode: {
          running: false,
          started: null,
          finished: null,
          stats: null,
          video_ready: before("encode"),
          final: before("mux"),
          ...state?.encode,
        },
      },
    },
    {
      source: `F:\\remux\\${folder.replace(/\.(FLAC|HDR10).*/, "")}.REMUX.AVC.mkv`,
      video: { crop: [0, 0, 0, 0], width: 1920, height: 1080, crf, tune: { "aq-mode": 3, "aq-strength": 0.8, "psy-rd": "1.0:0.0", ipratio: 1.3, pbratio: 1.2, bframes: 8, ref: 4 } },
      info: info(frames),
      audio: [audio("2.0", "DTS-HD MA", before("audio"))],
      subs: SUBS,
      ...json,
    },
  );
  return made;
}

/** defaultTune for x265. */
const TUNE_X265 = { "aq-mode": 5, "aq-strength": 0.9, "psy-rd": 1.4, "psy-rdoq": 1.2, ipratio: 1.4, pbratio: 1.3, bframes: 12, ref: 5 };

const generalFrames = 107_310;
const generalNow = 66_532;
const progress = (frames: number) =>
  `x264 [${((frames / generalFrames) * 100).toFixed(1)}%] ${frames}/${generalFrames} frames @ 18.42 fps | 22140 kb/s | 1:00:12 [-0:36:54] | 7324 MB [11812 MB]`;

const finishedEncode = (kbps: number, frames: number, crf: number) => ({
  bundle: {
    encodeJson: JSON.stringify({
      codec: "x264",
      tier: "transparent",
      rc: "crf",
      crf,
      preset: "veryslow",
      started: "2026-12-22 19:02",
      finished: "2026-12-22 20:41",
      stats: { frames, fps: 18.6, kbps, b_qp: 21.4, rc: "crf" },
    }),
    finalVerifyJson: JSON.stringify({ schema: 1, at: "2026-12-22 20:46:02", ok: true, errors: 0, warnings: 0, output: "OK: nothing to fix." }),
    x264LogTail: `encoded ${frames} frames, 18.60 fps, ${kbps} kb/s, duration 1:39:04.20`,
  },
  encode: {
    running: false,
    started: "2026-12-22 19:02",
    finished: "2026-12-22 20:41",
    stats: { frames, fps: 18.6, kbps, b_qp: 21.4, rc: "crf" },
    video_ready: true,
    final: true,
  },
  fresh: {
    final_exists: true,
    video_key: "a",
    encoded_key: "a",
    video_stale: false,
    mux_key: "b",
    mux_key_saved: "b",
    mux_stale: false,
    mux_at: "2026-12-22 20:45:40",
    verify_present: true,
    verify_ok: true,
    verify_errors: 0,
    verify_warnings: 0,
    verify_stale: false,
    vmaf_present: false,
    vmaf_stale: null,
  },
});

const friday = finishedEncode(20_842, 132_170, 18.7);
const detour = finishedEncode(19_315, 97_640, 19.2);

fake.films = [
  film({
    folder: GENERAL,
    modified: at("20:30"),
    next: "encode",
    crf: 18.4,
    frames: generalFrames,
    json: { audio: [audio("2.0", "DTS-HD MA", false, "Orchestral Score"), commentary(false)] },
    bundle: {
      ...tests([[17, 27120, 16.4, 17.7, 19.6, 95.9, 92.8], [18, 23380, 17.5, 18.8, 20.7, 95.3, 92.0], [19, 19940, 18.5, 19.8, 21.7, 94.6, 91.0]], 18.4, 22140, 34_900),
      encodeJson: JSON.stringify({ codec: "x264", rc: "crf", crf: 18.4, preset: "veryslow", started: `${TODAY} 19:29` }),
      progressLog: "x264.log",
      progressLogTail: [0, 1, 2, 3, 4, 5, 6, 7].map((step) => progress(generalNow - (7 - step) * 55)).join("\n"),
    },
    state: { encode: { running: true, started: `${TODAY} 19:29`, finished: null, stats: null, video_ready: false, final: false } },
  }),
  film({
    folder: NOSFERATU,
    modified: at("16:10"),
    next: "encode",
    crf: 19.9,
    frames: 136_420,
    json: {
      video: { crop: [240, 240, 0, 0], width: 1440, height: 1080, crf: 19.9 },
      audio: [audio("2.0", "DTS-HD MA", false, "Restored Score"), commentary(false)],
    },
    bundle: tests(
      [[17, 26480, 16.5, 17.8, 19.7, 95.8, 92.4], [18, 22710, 17.5, 18.9, 20.8, 95.2, 91.6], [19, 19320, 18.6, 20.0, 21.8, 94.4, 90.5]],
      18.3,
      21640,
      33_200,
      [18.3, 22950, 17.7, 19.0, 20.6, 95.4, 91.9],
    ),
    state: { width: 1440, crop: [240, 240, 0, 0], rate_set: null },
  }),
  ...EPISODES.map((folder, index) =>
    film({
      folder,
      modified: at("15:00") - index * HOURS,
      next: "encode",
      crf: 19.9,
      frames: 38_200 + index * 311,
      json: { audio: [audio("1.0", "LPCM", false)] },
      bundle: tests(
        [[17, 24100 + index * 700, 16.8, 18.0, 19.9, 95.6, 92.1], [18, 20650 + index * 620, 17.8, 19.1, 20.9, 94.9, 91.2], [19, 17480 + index * 540, 18.8, 20.2, 21.9, 94.1, 90.0]],
        Number((17.9 + index * 0.2).toFixed(1)),
        20980 + index * 210,
        31_000 + index * 400,
      ),
      state: { rate_set: null },
    }),
  ),
  film({
    folder: LIVING_DEAD,
    modified: at("14:20"),
    next: "encode",
    crf: 17.6,
    frames: 138_650,
    json: {
      codec: "x265",
      video: { crop: [0, 0, 0, 0], width: 3840, height: 2160, crf: 17.6, hdr: true, tune: TUNE_X265, max_cll: "812,164", max_cll_from: "measured", cll_mode: "full" },
      info: info(138_650, 3840, 2160),
      audio: [audio("1.0", "LPCM", false)],
    },
    state: { codec: "x265", hdr: true, width: 3840, height: 2160, info: info(138_650, 3840, 2160) },
  }),
  film({
    folder: CHARADE,
    modified: at("13:00"),
    next: "encode",
    crf: 0,
    frames: 162_900,
    json: {
      tier: "compact",
      video: { crop: [0, 0, 20, 20], width: 1920, height: 1040, rc: "2pass", bitrate: 11950, crf: null },
    },
    state: { tier: "compact", rc: "2pass", crf: null, bitrate: 11950, rc_label: "2-pass 11950", height: 1040, crop: [0, 0, 20, 20], tests: { logs: [], vmaf: [], has_results: false } },
  }),
  film({
    folder: FRIDAY,
    modified: at("20:46") - 24 * HOURS,
    next: "done",
    crf: 18.7,
    frames: 132_170,
    json: {
      audio: [audio("1.0", "LPCM", true), commentary(true)],
      tags: { imdb: "tt0032599", tmdb: "movie/3085" },
      links: { slowpics: ["https://slow.pics/c/example1"] },
    },
    bundle: {
      ...friday.bundle,
      ...tests([[18, 23110, 17.5, 18.7, 20.6, 95.4, 92.2], [19, 19880, 18.5, 19.8, 21.6, 94.7, 91.3]], 18.7, 20842, 33_600),
      rootFiles: ["chapters.xml", "film.json", "plan.txt", "video.vpy", "compare.vpy", `${FRIDAY}.mkv`],
    },
    state: {
      encode: friday.encode,
      final_freshness: friday.fresh,
      compare: {
        baked: false,
        labels: true,
        extra: [
          "F:\\Downloads\\His.Girl.Friday.1940.1080p.BluRay.x264-GRPA.mkv|GRPA|+1881",
          "F:\\Downloads\\His.Girl.Friday.1940.Criterion.1080p.BluRay.x264-GRPB.mkv|GRPB ^2,-1|-98",
          "F:\\Downloads\\His.Girl.Friday.1940.1080p.WEB-DL.H.264-GRPC.mkv|GRPC @46000=46120",
        ],
      },
    },
  }),
  film({
    folder: DETOUR,
    modified: at("18:00") - 48 * HOURS,
    next: "done",
    crf: 19.2,
    frames: 97_640,
    json: { audio: [audio("1.0", "LPCM", true)], tags: { imdb: "tt0037638", tmdb: "movie/20367" } },
    bundle: { ...detour.bundle, rootFiles: ["film.json", "video.vpy", "compare.vpy", `${DETOUR}.mkv`] },
    state: { encode: detour.encode, final_freshness: detour.fresh },
  }),
];

const souls = finishedEncode(38_410, 112_300, 17.4);
const godfrey = finishedEncode(11_948, 134_480, 0);
const resultJson = (json: string | undefined, patch: object) => JSON.stringify({ ...JSON.parse(json ?? "{}"), ...patch });
fake.films.push(
  film({
    folder: SOULS,
    modified: at("12:00") - 72 * HOURS,
    next: "done",
    crf: 17.4,
    frames: 112_300,
    json: {
      codec: "x265",
      video: { width: 3840, height: 2160, crf: 17.4, hdr: true, tune: TUNE_X265, max_cll: "640,120", max_cll_from: "measured", cll_mode: "full" },
      info: info(112_300, 3840, 2160),
      audio: [audio("1.0", "LPCM", true)],
      tags: { imdb: "tt0055830", tmdb: "movie/16093" },
    },
    bundle: {
      ...souls.bundle,
      encodeJson: resultJson(souls.bundle.encodeJson, { codec: "x265", stats: { frames: 112_300, fps: 4.1, kbps: 38_410, b_qp: 22.8, rc: "crf" } }),
      rootFiles: ["film.json", "video.vpy", "compare.vpy", `${SOULS}.mkv`],
    },
    state: {
      codec: "x265",
      hdr: true,
      width: 3840,
      height: 2160,
      info: info(112_300, 3840, 2160),
      encode: { ...souls.encode, stats: { frames: 112_300, fps: 4.1, kbps: 38_410, b_qp: 22.8, rc: "crf" } },
      final_freshness: souls.fresh,
    },
  }),
  film({
    folder: GODFREY,
    modified: at("12:00") - 96 * HOURS,
    next: "done",
    crf: 0,
    frames: 134_480,
    json: {
      tier: "compact",
      video: { rc: "2pass", bitrate: 11950, crf: null },
      audio: [audio("1.0", "LPCM", true)],
      tags: { imdb: "tt0028010", tmdb: "movie/13562" },
    },
    bundle: {
      ...godfrey.bundle,
      encodeJson: resultJson(godfrey.bundle.encodeJson, { tier: "compact", rc: "2pass", crf: null, bitrate: 11950 }),
      rootFiles: ["film.json", "video.vpy", "compare.vpy", `${GODFREY}.mkv`],
    },
    state: { tier: "compact", rc: "2pass", crf: null, bitrate: 11950, rc_label: "2-pass 11950", encode: godfrey.encode, final_freshness: godfrey.fresh },
  }),
);

const CHAPTERS = ["Main Titles", "The Morning Post", "Lunch for Three", "The Press Room", "Stop the Presses", "Walter's Last Trick"];
const chapterSeconds = [0, 312, 1184, 2230, 3655, 5010];
const clock = (seconds: number) => new Date(seconds * 1000).toISOString().slice(11, 19);
fake.chapters = {
  xml: [
    '<?xml version="1.0" encoding="UTF-8"?>',
    "<Chapters><EditionEntry>",
    ...CHAPTERS.map(
      (name, index) =>
        `<ChapterAtom><ChapterUID>${index + 1}</ChapterUID><ChapterTimeStart>${clock(chapterSeconds[index])}.000000000</ChapterTimeStart><ChapterDisplay><ChapterString>${name}</ChapterString><ChapterLanguage>eng</ChapterLanguage></ChapterDisplay></ChapterAtom>`,
    ),
    "</EditionEntry></Chapters>",
  ].join("\n"),
  qpfile: chapterSeconds.map((seconds) => `${Math.round((seconds * 24000) / 1001)} I\n`).join(""),
};

fake.jobs = [
  queueRunnerJob({ startedAt: at("19:29") / 1000 }),
  engineJob({ pid: 9001, dir: filmPath(GENERAL), folder: GENERAL, startedAt: at("19:29") / 1000 }),
];
fake.queue = {
  txt: [GENERAL, LIVING_DEAD, CHARADE].map(filmPath).join("\n"),
  logTail: `[${TODAY} 19:29:02] QUEUE start: 3 movies in queue.txt, steps: encode`,
  paused: false,
};
fake.engineFeatures = [
  ...REQUIRED_FEATURES,
  "rate_set",
  "queue_retry",
  "queue_expect",
  "queue_json",
  "suggest_names",
  "newbatch_plan",
  "queue_tests_on_create",
  "compare_align",
  "quick_compare",
  "encoder_defaults",
  "copy_settings",
  "describe",
  "describe_meta",
  "cleanup",
  "rename",
  "subs_check",
  "audio_layout",
  "tool_check",
  "test_sample",
  "newbatch_tags",
];
fake.exitFor = () => "0";

const SYNC: SyncReport = {
  sound: "01.flac",
  reference: { name: "English", file: "subs/film.en.srt", disc: false },
  tracks: SUBS.filter((track) => "file" in track).map((track, index) => ({
    index,
    file: (track as { file: string }).file,
    name: track.name,
    state: "ok" as const,
    summary: "In time",
    cues: 912,
    windows: [],
    confirmed: true,
    issues: [],
    text: null,
    fixable: false,
    ...(track.name === "German" ? { state: "fps" as const, summary: "Made for 25 fps", fixable: true } : {}),
    ...(track.name === "French"
      ? { state: "cut" as const, summary: "Another cut: in time until about 1:10:00, 0.9 s late to the end" }
      : {}),
  })),
  codes: [],
};

function describe(dir: string): DescribeResult {
  const remux = { name: "His.Girl.Friday.1940.1080p.BluRay.REMUX.AVC.LPCM.1.0", provides: "Video, audio, subtitles and chapters", credit: "the uploader" };
  const other = { name: "His.Girl.Friday.1940.1080p.WEB-DL.H.264", provides: "Comparisons", credit: "a friend" };
  const comp = { title: "Source vs Encode", url: "https://slow.pics/c/example1" };
  const note = (key: string, text: string) => ({
    key,
    origin: "auto" as const,
    auto: text,
    text,
    section: noteSectionFor(key),
    hidden: false,
  });
  const swap = (part: string) =>
    part
      .replace("Film (1990) — 1080p BluRay FLAC2.0", "His Girl Friday (1940) — 1080p BluRay FLAC1.0")
      .replace("Film.1990.1080p.x264-Clear", FRIDAY)
      .replace("21626 kbps", "20842 kbps")
      .replace("encoded 100 frames, 10.00 fps, 21626.91 kb/s", "encoded 132170 frames, 18.60 fps, 20842.00 kb/s");
  const frame = swap(FRAME);
  const result = describeResult({
    dir,
    name: FRIDAY,
    films: [{ dir, name: FRIDAY, episode: null, bitrate: 20842, size_percent: 62, final: true, source_online: true, log: true }],
    model: {
      sources: [
        { id: "remux", origin: "remux", auto: remux, ...remux, hidden: false },
        { id: "compare-1", origin: "compare", auto: other, ...other, hidden: false },
      ],
      comps: [{ id: "comp-1", origin: "auto", auto: comp, ...comp, hidden: false }],
      notes: [
        note("video-share", "Encoded video bitrate is 65% of the source video bitrate."),
        note("audio-1", "AUDIO 1 was converted to FLAC 1.0 16-bit from LPCM 1.0."),
        {
          key: "custom-1",
          origin: "custom",
          auto: null,
          text: "English subtitles OCR-ed from Source 1.",
          section: "subtitles",
          hidden: false,
        },
        note("chapters", "Chapters included from source."),
        note("qpfile", "Set IDR frames on chapters with QP file."),
      ],
      series: null,
    },
    frame,
    memory: { names: [], provides: [], credits: [], notes: [] },
  });
  const text = composeText(result, draftFromResult(result));
  return { ...result, text, current: text };
}

const item = (path: string, size: number, kind: string) => ({ path, size: size * GB, kind, mtime: 1 });
const cleanup = (folder: string, items: ReturnType<typeof item>[], reason = "") => ({
  dir: filmPath(folder),
  folder,
  eligible: !reason,
  reason,
  final: null,
  items,
  total: items.reduce((sum, { size }) => sum + size, 0),
});
fake.sizes = Object.fromEntries(
  fake.films.map(({ folder }, index) => {
    const done = [FRIDAY, DETOUR, SOULS, GODFREY].includes(folder.folder);
    const [finalBytes, videoBytes, testBytes] = [done ? 14.2 * GB : 0, done ? 13.4 * GB : index ? 0 : 7.2 * GB, 2.6 * GB];
    return [folder.path, { finalBytes, videoBytes, testBytes, totalBytes: finalBytes + videoBytes + testBytes }];
  }),
);

fake.answer = (args) => {
  switch (args[0]) {
    case "encoder-defaults": {
      const x265 = { "aq-mode": 5, "aq-strength": 0.9, "psy-rd": 1.4, "psy-rdoq": 1.2, ipratio: 1.4, pbratio: 1.3, bframes: 12, ref: 5 };
      return { x264: { values: { ...QUICK_TUNE, "aq-strength": 0.7 }, built_in: QUICK_TUNE }, x265: { values: x265, built_in: x265 } };
    }
    case "describe":
      return describe(args[args.indexOf("--dir") + 1]);
    case "subs-check":
      return SYNC;
    case "suggest-names":
      return args
        .filter((arg) => arg.endsWith(".mkv"))
        .map((src) => {
          const parts = {
            ...EMPTY_PARTS,
            title: "Sherlock.Holmes",
            year: "1954",
            season: "S01",
            episode: `E${/E(\d+)/.exec(src)?.[1] ?? "01"}`,
            resolution: "1080p",
            source: "BluRay",
            audio: "FLAC1.0",
            codec: "x264",
            group: "Clear",
          };
          return { ...parts, src, name: joinReleaseName(parts), dir: "", exists: false, error: null };
        });
    case "cleanup":
      return {
        films: [
          cleanup(FRIDAY, [item("video.264", 13.4, "video"), item("tests/crf_18.mkv", 1.3, "test"), item("tests/crf_19.mkv", 1.3, "test")]),
          cleanup(DETOUR, [item("video.264", 13.4, "video"), item("tests/crf_19.mkv", 2.6, "test")]),
        ],
      };
    default:
      return undefined;
  }
};
