import { describe, expect, it } from "vitest";
import type { EngineFilmState, EngineJob, FilmBundle, FilmFolder } from "../bridge";
import { mapLiveFilm } from "../filmMapping";
import { slowPicsLinksFromConfig } from "../film-mapping/final";

describe("slow.pics proof links", () => {
  it("lists captured comparisons and the generated plots/bitrate proof pages", () => {
    expect(slowPicsLinksFromConfig({
      slowpics: ["https://slow.pics/c/compare"],
      proofs: {
        bitrate: { url: "https://slow.pics/c/bitrate" },
        plots: { url: "https://slow.pics/c/plots" },
      },
    })).toEqual([
      "https://slow.pics/c/compare",
      "https://slow.pics/c/bitrate",
      "https://slow.pics/c/plots",
    ]);
    expect(slowPicsLinksFromConfig({ proofs: { bitrate: { url: "not a slowpics link" } } })).toBeUndefined();
  });
});

const folderName = "Test.Film.2024.1080p.BluRay.FLAC2.0.x264-Clear";

const folder: FilmFolder = {
  folder: folderName,
  path: `D:\\films\\_work\\${folderName}`,
  modified: 1_797_712_814_000,
};

const filmJson = `{
  // comments are allowed in film.json
  "name": "${folderName}",
  "source": "F:\\\\Downloads\\\\Test.Film.2024.mkv",
  "codec": "x264",
  "tier": "transparent",
  "created": "2026-12-19 22:39",
  "video": {
    "crop": [0, 0, 22, 22],
    "width": 1920,
    "height": 1038,
    "resize": "Spline36",
    "rc": "crf",
    "crf": 20.0,
    "preset": "veryslow",
    "bake": false,
    "hdr": false,
    "dv": false,
    "max_cll": "",
    "dither": "error_diffusion",
    "tune": { "aq-mode": 3, "aq-strength": 0.8 },
    "filters": { "edges": ["top", "bottom"] }
  },
  "info": { "width": 1920, "height": 1080, "fps": "24/1", "frames": 164889 },
  "audio": [
    {
      "track": 0,
      "stream": 1,
      "lang": "swe",
      "title": "",
      "src": "DTS-HD MA",
      "label": "5.1",
      "channels": 6,
      "commentary": false,
      "default": true,
      "bits": 24,
      "action": "DD+ 5.1 1024",
      "engine": "deew",
      "fmt": "ddp",
      "bitrate": 1024,
      "downmix": "",
      "suffix": "DDP5.1",
      "file": "audio/01.ec3",
      "mkv_name": "Original Mix",
      "desc": "swe / DD+ 5.1 / Original Mix (from DTS-HD MA 5.1)",
      "done": false
    }
  ],
  "subs": [
    { "file": "subs/film.eng.sdh.srt", "lang": "en-GB", "name": "English (GB) SDH", "default": true, "forced": false, "enabled": true, "codec": "subrip" },
    { "file": "subs/film.pgs.sup", "lang": "en-GB", "name": "English (GB) (PGS)", "default": false, "forced": false, "enabled": false, "codec": "hdmv_pgs_subtitle" }
  ],
  "tags": { "imdb": "tt1234567" },
  "links": { "slowpics": ["https://slow.pics/c/abc"] }
}`;

const englishTests = [
  "test kb/s QP I QP P QP B ratio VMAF 5% low",
  "crf_18 18000 18.0 19.0 20.0 0.85 92.50 87.10",
  "crf_20 25000 20.0 21.0 22.0 1.18 94.10 89.20",
  "recommended by tests: CRF 19.0 -> for the full film ~19000 kb/s, QP B ~19.0, ratio ~1.02",
  "step: 0.1 CRF = ~1200 kb/s here (from 2 measured CRFs: crf_18, crf_20)",
].join("\n");

const legacyTests = [
  "test kb/s QP I QP P QP B raport VMAF 5% low",
  "crf_18 18000 18.0 19.0 20.0 0.85 92.50 87.10",
  "crf_20 25000 20.0 21.0 22.0 1.18 94.10 89.20",
  "recomandat de teste: CRF 19.0 -> pe tot filmul ~19000 kb/s, QP B ~19.0, raport ~1.02",
  "pas: 0.1 CRF = ~1200 kb/s aici (din 2 CRF-uri masurate: crf_18, crf_20)",
].join("\n");

const variantTests = [
  "test kb/s QP I QP P QP B ratio VMAF 5% low",
  "crf_18 26210 20.03 21.32 22.16 1.18 96.75 93.60",
  "crf_19 24050 21.08 22.17 22.94 1.05 96.16 92.78",
  "crf_20 21975 21.99 22.90 23.71 0.93 95.48 91.89",
  "crf_22_aq07crf22 * 16899 23.77 24.62 25.71 0.66 92.98 88.40",
  "crf_24 11622 25.40 26.40 27.61 0.42 88.53 82.47",
  "recommended by tests: CRF 22.1 -> for the full film ~16794 kb/s, QP B ~27.3, ratio ~0.62",
  "step: 0.1 CRF = ~233 kb/s here (from 4 measured CRFs: 18, 19, 20, 24)",
].join("\n");

function bundle(overrides: Partial<FilmBundle> = {}): FilmBundle {
  return {
    filmJson,
    planTxt: "film test 18,20   tests sample frames",
    encodeJson: null,
    testsResultTxt: englishTests,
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
    rootFiles: ["chapters.xml", "film.json", "plan.txt", "qpfile.txt", "video.vpy"],
    testFiles: [
      "compare_files.vpy",
      "crf_18.log",
      "crf_18.mkv",
      "crf_20.log",
      "crf_20.mkv",
      "rezultate.txt",
      "sample_src.mkv",
    ],
    audioFiles: ["01.shim.log"],
    subtitleFiles: ["film.eng.sdh.srt", "film.pgs.sup"],
    modified: folder.modified,
    ...overrides,
  };
}

function state(overrides: Partial<EngineFilmState> = {}): EngineFilmState {
  return {
    dir: folder.path,
    folder: folderName,
    name: folderName,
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
    height: 1038,
    crop: [0, 0, 22, 22],
    info: { width: 1920, height: 1080, fps: "24/1", frames: 164889 },
    created: "2026-12-19 22:39",
    audio: { total: 1, needed: 1, done: 0 },
    tests: {
      logs: ["crf_18.log", "crf_20.log"],
      vmaf: ["crf_18.vmaf.json", "crf_20.vmaf.json"],
      has_results: true,
    },
    encode: {
      running: false,
      started: null,
      finished: null,
      stats: null,
      video_ready: false,
      final: false,
    },
    checklist: {
      new: true,
      edges: true,
      test: true,
      encode: false,
      audio: false,
      mux: false,
      tags: false,
      compare: false,
      descriere: false,
    },
    rows: [
      { key: "new", done: true, label: "new (film.json, video.vpy, qpfile)" },
      { key: "edges", done: true, label: "edges (dirty lines)" },
      { key: "test", done: true, label: "test (2 logs in tests\\)" },
      { key: "descriere", done: false, label: "description (descriere.txt)" },
    ],
    next: "film encode --crf 20   (ratio 1.0 at ~18.8 from tests; choose via tests\\compare.bat)",
    next_key: "encode",
    warnings: [],
    final_freshness: {
      final_exists: false,
      video_key: "abc",
      mux_key: "def",
      verify_present: false,
    },
    updated_ts: 1_797_712_814,
    job: null,
    ...overrides,
  };
}

function encoderJob(overrides: Partial<EngineJob> = {}): EngineJob {
  return {
    pid: 42,
    name: "x265.exe",
    kind: "encoder",
    action: "",
    dir: folder.path,
    folder: folderName,
    cmd: "x265.exe --input - --output out.hevc",
    ...overrides,
  };
}

describe("mapLiveFilm", () => {
  it("maps a tested transparent x264 film into the workflow view", () => {
    const film = mapLiveFilm(folder, bundle(), state(), [], 1_797_713_000_000);

    expect(film.title).toBe("Test Film");
    expect(film.year).toBe("2024");
    expect(film.codec).toBe("x264");
    expect(film.tier).toBe("transparent");
    expect(film.group).toBe("Clear");
    expect(film.section).toBe("working");
    expect(film.status).toBe("Tests done, next encode");
    expect(film.subtitle).toBe("Clear, CRF 20, BluRay");
    expect(film.nextKey).toBe("encode");
    expect(film.nextTab).toBe("encode");
    expect(film.nextLabel).toBe("Encode at CRF 20");
    expect(film.defaultTab).toBe("encode");
    expect(film.nextAction).toContain("film encode --crf 20");
    expect(film.hasFinal).toBe(false);
    expect(film.finalName).toBe(`${folderName}.mkv`);

    expect(film.badges.map((badge) => badge.label)).toEqual([
      "1920×1038",
      "1080p",
      "x264",
      "Transparent",
      "BluRay",
      "Clear",
      "tested",
    ]);

    expect(film.videoConfig).toMatchObject({
      crop: [0, 0, 22, 22],
      width: 1920,
      height: 1038,
      rc: "crf",
      crf: 20,
      preset: "veryslow",
      edges: ["top", "bottom"],
      tune: { "aq-mode": 3, "aq-strength": 0.8 },
      cll_mode: "off",
    });
    expect(film.videoConfig?.x265_extra).toBe("");
    expect(film.sourceInfo).toMatchObject({ width: 1920, height: 1080, fps: "24/1", frames: 164889 });

    expect(film.audio).toHaveLength(1);
    expect(film.audio?.[0]).toMatchObject({
      index: 0,
      track: 0,
      lang: "swe",
      engine: "deew",
      fmt: "ddp",
      bitrate: 1024,
      mkvName: "Original Mix",
      default: true,
      commentary: false,
      done: false,
      shimLog: "audio/01.shim.log",
    });
    expect(film.audioIncludedCount).toBe(1);

    expect(film.subs).toHaveLength(2);
    expect(film.subs?.[0]).toMatchObject({
      lang: "en-GB",
      name: "English (GB) SDH",
      enabled: true,
      codec: "subrip",
    });
    expect(film.subs?.[1]).toMatchObject({ enabled: false, codec: "hdmv_pgs_subtitle" });
    expect(film.subtitleCount).toBe(2);
    expect(film.subtitleEnabledCount).toBe(1);

    expect(film.checklist).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "test", done: true, detail: "(2 logs in tests\\)" }),
        expect.objectContaining({ key: "descriere", done: false, detail: "(descriere.txt)" }),
      ]),
    );
    expect(film.workflow?.map((step) => [step.key, step.state])).toEqual([
      ["video", "done"],
      ["tests", "done"],
      ["audio", "pending"],
      ["subtitles", "optional"],
      ["mux", "pending"],
      ["encode", "active"],
      ["final", "pending"],
    ]);
    expect(film.slowPicsLinks).toEqual(["https://slow.pics/c/abc"]);
    expect(film.tags).toEqual({ imdb: "tt1234567", tmdb: undefined, tvdb: undefined });
    expect(film.encode).toBeUndefined();
  });

  it("parses the English test table and recommendation", () => {
    const film = mapLiveFilm(folder, bundle(), state(), []);
    const tests = film.tests;
    expect(tests).toBeDefined();
    expect(tests?.rows).toHaveLength(2);
    expect(tests?.rows[0]).toMatchObject({
      id: "crf_18",
      kbps: "18 000",
      qpB: "20.0",
      ratio: "0.85",
      vmaf: "92.50",
      low5: "87.10",
      mark: "nearest",
    });
    expect(tests?.rows[1]).toMatchObject({
      id: "crf_20",
      mark: null,
    });
    expect(tests?.crfInput).toBe("18,20");
    expect(tests?.applyCrf).toBe("19");
    expect(tests?.files).toEqual(["crf_18.mkv", "crf_20.mkv", "sample_src.mkv"]);
  });

  it("parses the legacy Romanian test table to the same recommendation", () => {
    const film = mapLiveFilm(folder, bundle({ testsResultTxt: legacyTests }), state(), []);
    expect(film.tests?.applyCrf).toBe("19");
    expect(film.tests?.rows[0].mark).toBe("nearest");
    expect(film.crfModel?.recommended).toBe(19);
  });

  it("marks the measured row that is the recommendation", () => {
    const film = mapLiveFilm(
      folder,
      bundle({ testsResultTxt: englishTests.replace("CRF 19.0 ->", "CRF 20.0 ->") }),
      state(),
      [],
    );
    expect(film.tests?.rows.map((row) => row.mark)).toEqual([null, "recommended"]);
  });

  it("marks no row when the tests recommend nothing", () => {
    const film = mapLiveFilm(
      folder,
      bundle({
        testsResultTxt: [
          "test kb/s QP I QP P QP B ratio VMAF 5% low",
          "crf_17 54128 18.69 20.40 21.62 2.50 95.39 92.03",
          "crf_18 52098 19.21 20.78 22.04 2.36 95.20 92.04",
          "crf_19 48169 20.04 21.37 22.82 2.11 94.74 91.64",
        ].join("\n"),
        testsCrfPointsJson: JSON.stringify({
          src_kbps: 35153,
          points: [[17, 54128.43, 21.62], [18, 52097.53, 22.04], [19, 48168.72, 22.82]],
          recommended: null,
        }),
      }),
      state(),
      [],
    );
    expect(film.tests?.rows.map((row) => row.mark)).toEqual([null, null, null]);
    expect(film.tests?.applyCrf).toBeUndefined();
    expect(film.crfModel?.recommended).toBeNull();
  });

  it("keeps starred variant rows and attaches their changed settings", () => {
    const film = mapLiveFilm(
      folder,
      bundle({
        testsResultTxt: variantTests,
        testsVariantsJson: JSON.stringify({
          crf_18: [],
          crf_22_aq07crf22: ["aq-strength=0.7"],
          crf_24: [],
        }),
        testsCrfPointsJson: JSON.stringify({ src_kbps: 22461 }),
      }),
      state(),
      [],
    );
    const tests = film.tests;
    expect(tests?.rows).toHaveLength(5);
    expect(tests?.rows.find((row) => row.test === "crf_22_aq07crf22")).toMatchObject({
      variant: true,
      settings: ["aq-strength=0.7"],
      crf: 22,
      mark: null,
    });
    expect(tests?.rows.some((row) => row.mark === "recommended")).toBe(false);
    // 22 was measured only as a variant, so 24 is the nearest one of the film itself.
    expect(tests?.rows.filter((row) => row.mark).map((row) => [row.test, row.mark])).toEqual([["crf_24", "nearest"]]);
    expect(film.crfModel?.points.map((point) => point.crf)).toEqual([18, 19, 20, 24]);
    expect(tests?.bitrate).toEqual({ sourceKbps: 22461, targetKbps: 16794, capKbps: 16845.75 });
  });

  it("does not call a stream encoded that mux refuses for its frame count", () => {
    const encode = { running: false, started: "a", finished: "b", stats: null, video_ready: false, final: false };
    const step = (error: string | null) =>
      mapLiveFilm(folder, bundle({ encodeJson: JSON.stringify({ rc: "crf", crf: 20, started: "a", finished: "b" }) }),
        state({ encode: { ...encode, error } }), []).encode?.progress.percent;
    expect(step("wrote 90 of 100 frames")).toBe(0);
    expect(step(null)).toBe(100);
  });

  it("shows live 2-pass progress from the newest log and the encoder job", () => {
    const x265Tail = [
      "x265 [info]: HEVC encoder version 4.3",
      "12345 Frames @ 2.50 FPS | 19000.00 kb/s | 512.00 MB",
    ].join("\n");
    const runningState = state({
      encode: {
        running: true,
        started: "2026-12-20 01:00",
        finished: null,
        stats: null,
        video_ready: false,
        final: false,
      },
    });
    const film = mapLiveFilm(
      folder,
      bundle({
        encodeJson: JSON.stringify({ rc: "2pass", bitrate: 11950, started: "2026-12-20 01:00" }),
        x265LogTail: x265Tail,
        progressLog: "x265.log",
        progressLogTail: x265Tail,
      }),
      runningState,
      [encoderJob()],
      1_797_713_000_000,
    );

    expect(film.jobPhase).toBe("encode");
    expect(film.workflow?.find((step) => step.key === "encode")?.state).toBe("active");
    expect(film.encode).toBeDefined();
    expect(film.encode?.progress.percent).toBeCloseTo((12345 / 164889) * 100, 5);
    expect(film.encode?.progress).toMatchObject({ frames: 12345, totalFrames: 164889, fps: 2.5, kbps: 19000, pass: 2 });
    expect(film.encode?.progress.secondsLeft).toBeCloseTo((164889 - 12345) / 2.5, 5);
    expect(film.encode?.progress.sizeMb).toBeCloseTo((19000 * 125 * (12345 / 24)) / 1024 ** 2, 5);
    expect(film.encode?.rate).toEqual({ crf: null, bitrate: 11950 });
    const log = film.encode?.progress.log ?? [];
    expect(log[log.length - 1]?.text).toContain("12345 Frames @ 2.50 FPS");
  });

  it("suggests more B-frames from the x264 log only when the helper was hit over 5%", () => {
    const tail = "x264 [INFO]: consecutive B-frames:  1.0%  2.2%  6.0% 14.7% 13.2% 37.0%  8.0%  8.8%  9.0%";
    expect(mapLiveFilm(folder, bundle({ x264LogTail: tail }), state(), []).bframesHint).toBe(
      "B-frames 8: 9.0% reached the limit — try 10–12",
    );
    const below = tail.replace("9.0%", "4.0%");
    expect(mapLiveFilm(folder, bundle({ x264LogTail: below }), state(), []).bframesHint).toBeUndefined();
    expect(mapLiveFilm(folder, bundle({ x264LogTail: tail }), state({ codec: "x265" }), []).bframesHint).toBeUndefined();
  });

  it.each([
    ["x264", "x264 [50.0%] 100/200 frames @ 100.0 fps | 12000.50 kb/s | 0:00:01 [-0:00:01] | 10.25 MB [20.50 MB]"],
    ["x265", "[50.0%] 100/200 Frames @ 100.0 FPS | 12000.50 kb/s | 0:00:01 [-0:00:01] | 10.25 MB [20.50 MB]"],
  ])("reads direct-vpy progress for %s and uses its frame total", (codec, tail) => {
    const runningState = state({
      codec,
      encode: {
        running: true,
        started: "2026-12-20 01:00",
        finished: null,
        stats: null,
        video_ready: false,
        final: false,
      },
    });
    const film = mapLiveFilm(
      folder,
      bundle({
        x264LogTail: codec === "x264" ? tail : null,
        x265LogTail: codec === "x265" ? tail : null,
        progressLog: `${codec}.log`,
        progressLogTail: tail,
      }),
      runningState,
      [encoderJob({ name: `${codec}.exe` })],
      1_797_713_000_000,
    );

    expect(film.encode?.progress.percent).toBe(50);
    expect(film.encode?.progress).toMatchObject({ frames: 100, totalFrames: 200, fps: 100, kbps: 12000.5, secondsLeft: 1 });
  });

  it("shows a persisted running encode as interrupted when no worker is live", () => {
    const stale = state({
      encode: {
        running: true,
        started: "2026-12-21 16:58",
        finished: null,
        stats: null,
        video_ready: false,
        final: false,
      },
      next_key: "encode_running",
      job: null,
    });
    const staleTail = "1851 Frames @ 58.62 FPS | 12168.00 kb/s | 0.10 GB";
    const film = mapLiveFilm(
      folder,
      bundle({
        x264LogTail: staleTail,
        progressLogTail: staleTail,
      }),
      stale,
      [],
      1_797_875_200_000,
    );
    expect(film.jobPhase).toBeUndefined();
    expect(film.status).toBe("Encode interrupted");
    expect(film.headerStatus.label).toBe("Interrupted");
    expect(film.encode?.interrupted).toBe(true);
    expect(film.encode?.progress.percent).toBeGreaterThan(0);
    expect(film.encode?.progress).toMatchObject({ secondsLeft: null, elapsed: null });
  });

  it("carries the saved Compare preset into the Film so Final can reopen it", () => {
    const saved = state({
      compare: {
        baked: true,
        extra: ["C:\\alt.mkv|Alt|+50", "C:\\second.mkv|Second|-8"],
        labels: false,
      },
    });
    const film = mapLiveFilm(folder, bundle(), saved, []);
    expect(film.compare).toEqual({
      baked: true,
      extra: ["C:\\alt.mkv|Alt|+50", "C:\\second.mkv|Second|-8"],
      labels: false,
    });
    expect(mapLiveFilm(folder, bundle(), state({ compare: null }), []).compare).toBeUndefined();
  });

  it("shows a series episode code in the film title instead of collapsing every episode", () => {
    const show = "The.Show.2020.S01E01.1080p.BluRay.x264-Clear";
    const seriesFolder = { ...folder, folder: show, path: `D:\\films\\_work\\${show}` };
    const config = filmJson.replace(folderName, show);
    const live = state({ folder: show, dir: seriesFolder.path, name: show });
    const film = mapLiveFilm(seriesFolder, bundle({ filmJson: config }), live, []);
    expect(film.title).toBe("The Show · S01E01");
    expect(film.year).toBe("2020");
    expect(film.release).toBe(show);
  });
});
