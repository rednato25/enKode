import { describe, expect, it } from "vitest";
import { predictCrf } from "../crfModel";
import { mapLiveFilm } from "../filmMapping";
import { makeFilm } from "../../test/fixtures";

const TABLE = [
  "---- tests (film test) ----",
  "test                        kb/s   QP I   QP P   QP B    ratio    VMAF  5% low",
  "crf_15 x                   20995  15.33  16.04  17.39     1.20   98.50   96.00",
  "crf_16                     17995  16.33  17.04  18.39     0.98   98.10   95.38",
  "crf_16_aq07 *              17000  16.40  17.10  18.50     0.92       -       -",
  "crf_17                     15390  17.35  18.07  19.43     0.79       -       -",
  "crf_18                     13015  18.40  19.14  20.50     0.63   97.15   93.86",
  " x = different resolution than the current movie (1920x816), ignored for recommendation: crf_15 1920x800",
  "",
  "WHICH CRF TO USE:",
  "  recommended by tests : CRF 16    -> for the full film ~18394 kb/s, QP B ~18.4, ratio ~1.00",
  "  range over 4 finished film(s) of this series: ~17500 to ~19000 kb/s",
  "  step: 0.1 CRF = ~307 kb/s here (from 3 measured CRFs: 16, 17, 18)",
].join("\n");
const POINTS = JSON.stringify({
  codec: "x264",
  src_kbps: 30431,
  points: [
    [16.0, 17995.19, 18.39],
    [17.0, 15389.82, 19.43],
    [18.0, 13015.21, 20.5],
  ],
});

function map(bundle = {}, state = {}) {
  const film = makeFilm({
    folder: "Rassvet.1970.1080p.BluRay.x264-Clear",
    bundle: { testsResultTxt: TABLE, testsCrfPointsJson: POINTS, ...bundle },
    state,
  });
  return mapLiveFilm(film.folder, film.bundle, film.state, []);
}

describe("test table", () => {
  it("keeps the rows without VMAF and marks tests of another picture size", () => {
    const { rows } = map().tests!;
    expect(rows.map((row) => row.test)).toEqual(["crf_15", "crf_16", "crf_16_aq07", "crf_17", "crf_18"]);
    expect(rows[0]).toMatchObject({ stale: true, mark: null });
    expect(rows[2]).toMatchObject({ variant: true, vmaf: "—" });
    expect(rows[3]).toMatchObject({ vmaf: "—", low5: "—" });
  });
});

describe("crfModel of a film", () => {
  it("reads points, VMAF, calibration and range", () => {
    const model = map().crfModel!;
    expect(model.points).toHaveLength(3);
    expect(model.points[0]).toMatchObject({ crf: 16, vmaf: 98.1, low5: 95.38 });
    expect(model.points[1].vmaf).toBeUndefined();
    expect(model.recommended).toBe(16);
    expect(predictCrf(model, 16).kbps).toBeCloseTo(18394, 0);
    expect(model.calibration!.low).toBeLessThan(model.calibration!.kcorr);
    expect(model.calibration!.high).toBeGreaterThan(model.calibration!.kcorr);
  });

  it("is the same object while the tests stay the same", () => {
    expect(map().crfModel).toBe(map({ x264LogTail: "new log line" }).crfModel);
    expect(map({ testsCrfPointsJson: null }).crfModel?.points).toHaveLength(3);
  });

  it("is null without tests", () => {
    expect(map({ testsResultTxt: null, testsCrfPointsJson: null }).crfModel).toBeNull();
  });

  it("passes on when the rate was chosen and tests ran", () => {
    const film = map({}, { rate_set: "2026-12-23 01:02:03", tests: { logs: [], has_results: true, at: "2026-12-23 00:00:00" } });
    expect(film).toMatchObject({ rateSet: "2026-12-23 01:02:03", testsAt: "2026-12-23 00:00:00" });
    expect(map().rateSet).toBeNull();
  });
});

describe("encode state", () => {
  const running = { encode: { running: true, started: "2026-12-23 01:00", finished: null, stats: null, video_ready: false, final: false } };
  const job = { pid: 1, name: "x265.exe", kind: "encoder", action: "", dir: "", folder: "", cmd: "" };

  it("shows preparation, not the log of the previous encode, until the encoder writes", () => {
    const film = makeFilm({
      folder: "Bake.1969.1080p.UHD.BluRay.x265-Clear",
      bundle: { x265LogTail: "162731 Frames @ 2.926 FPS | 23744 kb/s | 20145 MB\nencoded 162737 frames in 55624.48s (2.93 fps), 23736.79 kb/s, Avg QP:21.63" },
      state: { codec: "x265", bake: true, hdr: true, dv: true, ...running },
    });
    const { encode } = mapLiveFilm(film.folder, film.bundle, film.state, [{ ...job, dir: film.folder.path }]);
    expect(encode?.progress).toMatchObject({ percent: 0, frames: 0, kbps: 0 });
    expect(encode?.steps.map((step) => [step.label, step.state])).toEqual([
      ["Prepare", "active"],
      ["x265", "pending"],
      ["Dolby Vision", "pending"],
      ["Audio", "done"],
      ["Mux and checks", "pending"],
    ]);
  });

  it("leaves HDR steps out of an SDR film", () => {
    const film = map({}, running);
    expect(film.encode?.interrupted).toBe(true);
    expect(film.encode?.steps.map((step) => step.label)).toEqual(["x264", "Audio", "Mux and checks"]);
  });
});

describe("encodeResult", () => {
  const encodeJson = JSON.stringify({
    codec: "x264", rc: "crf", crf: 16, started: "2026-12-22 23:27", finished: "2026-12-23 01:02",
    stats: { frames: 127609, fps: 22.49, kbps: 18246.98, b_qp: 18.25 },
  });
  it("needs a finished encode", () => {
    expect(map({ encodeJson }).encodeResult).toMatchObject({ crf: 16, kbps: 18246.98, qpB: 18.25, elapsed: 5700 });
    expect(map().encodeResult).toBeUndefined();
  });
});
