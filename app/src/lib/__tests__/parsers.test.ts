import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { formFromAudioDefaults, sameAudioDefaults, valuesFromAudioDefaultsForm, type AudioDefaultsValues } from "../audioDefaults";
import { readFlagValue, setToggleEnabled, TOGGLE_FIELDS, toggleEnabled, validateExtraFlags, writeFlagValue } from "../encoderOptions";
import { normalizePath, statusFromEngine } from "../engine";
import {
  buildQueueAddArgs,
  buildQueueAddTestArgs,
  formatQueueTestSpec,
  isQueueRunnerJob,
  isQueueRunnerForEngine,
  parseQueueItems,
  parseQueueTestSpec,
  previewEncodeCrf,
  queueItemPath,
  resolveQueueFilm,
} from "../queue";
import { hasSdhMarker, setSdhMarker } from "../subtitles";
import { addTrackerSlowpicsLink, parseTrackerDatabase, serializeTrackerDatabase } from "../tracker";

const REQUIRED_FEATURES = [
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
];

describe("statusFromEngine", () => {
  it("is ready only when commit and every required feature are present", () => {
    const info = {
      path: "D:\\films\\_tools\\film.py",
      commit: "bc73401",
      features: [...REQUIRED_FEATURES],
      python: "python.exe",
    };
    expect(statusFromEngine(info).ready).toBe(true);
    expect(statusFromEngine(info).issues).toEqual([]);

    const missingFeature = statusFromEngine(info, ["state --json: failed"]);
    expect(missingFeature.ready).toBe(false);
    expect(missingFeature.issues).toContain("state --json: failed");

    const oldEngine = statusFromEngine({
      ...info,
      features: REQUIRED_FEATURES.filter((feature) => feature !== "english_output"),
    });
    expect(oldEngine.ready).toBe(false);
    expect(oldEngine.issues).toContain("engine feature english_output is missing");

    expect(statusFromEngine({ ...info, commit: "" }).ready).toBe(false);
    expect(statusFromEngine(null).ready).toBe(false);
  });
});

describe("normalizePath", () => {
  it("normalizes slashes, trailing separators, and case", () => {
    expect(normalizePath("D:/Films/_work/Film/")).toBe("d:\\films\\_work\\film");
    expect(normalizePath("D:\\films\\\\_work\\\\")).toBe("d:\\films\\\\_work");
    expect(normalizePath("")).toBe("");
    expect(normalizePath(null)).toBe("");
  });
});

describe("parseQueueItems and resolveQueueFilm", () => {
  const films = [
    { id: "Film.A.2024", path: "D:\\films\\_work\\Film.A.2024", title: "A" },
    { id: "Film.B.2025", path: "D:\\films\\_work\\Folder.B", title: "B" },
  ] as Film[];

  it("ignores comments and blank lines in queue.txt", () => {
    expect(parseQueueItems("# paused\n\nFilm.A.2024\r\n  Film.B.2025  \n# done\n")).toEqual([
      "Film.A.2024",
      "Film.B.2025",
    ]);
    expect(parseQueueItems(null)).toEqual([]);
  });

  it("resolves entries by full path, id, or folder basename", () => {
    expect(resolveQueueFilm("D:/films/_work/Folder.B/", films)?.title).toBe("B");
    expect(resolveQueueFilm("film.a.2024", films)?.title).toBe("A");
    expect(resolveQueueFilm("D:\\films\\_work\\Film.A.2024", films)?.title).toBe("A");
    expect(resolveQueueFilm("Missing.2026", films)).toBeUndefined();
  });

  it("parses queued test lines and resolves their folder part to the film", () => {
    const line =
      "D:\\films\\_work\\Folder.B\ttest " +
      JSON.stringify({
        mode: "crf",
        value: "18,19,20",
        variants: ["aq085:aq-strength=0.85", "deblock:extra=--deblock -4:-4"],
      });
    expect(parseQueueItems(line)).toEqual([line]);
    expect(queueItemPath(line)).toBe("D:\\films\\_work\\Folder.B");
    expect(resolveQueueFilm(line, films)?.title).toBe("B");
    expect(parseQueueTestSpec(line)).toEqual({
      spec: {
        mode: "crf",
        value: "18,19,20",
        variants: ["aq085:aq-strength=0.85", "deblock:extra=--deblock -4:-4"],
      },
    });
    expect(formatQueueTestSpec({ mode: "crf", value: "18,19,20", variants: ["aq085:x"] })).toBe(
      "Tests · CRF 18,19,20 · variant: aq085 (x)",
    );
    expect(formatQueueTestSpec({ mode: "bitrate", value: "11950", variants: [] })).toBe(
      "Tests · 11950 kb/s",
    );
    expect(parseQueueTestSpec("D:\\films\\_work\\Folder.B")).toEqual({});
    expect(parseQueueTestSpec("Folder.B\tbad payload").error).toBe("Unknown queue entry");
    expect(parseQueueTestSpec("Folder.B\ttest {broken").error).toBe("Invalid queued test");
  });

  it("builds queue-add arguments that keep the runner stopped and optionally save the chosen CRF", () => {
    expect(buildQueueAddArgs("D:\\films\\_work\\Film.A.2024")).toEqual([
      "queue",
      "add",
      "D:\\films\\_work\\Film.A.2024",
      "--no-start",
    ]);
    expect(buildQueueAddArgs("D:\\films\\_work\\Film.A.2024", { crf: " 22.5 " })).toEqual([
      "queue",
      "add",
      "D:\\films\\_work\\Film.A.2024",
      "--no-start",
      "--crf",
      "22.5",
    ]);
    expect(buildQueueAddArgs("D:\\films\\_work\\Film.A.2024", { crf: "  " })).not.toContain("--crf");
  });

  it("keeps queue-addtest on the app's hidden runner path and preserves variants", () => {
    expect(
      buildQueueAddTestArgs(
        "D:\\films\\_work\\ep3.mkv.1080p.BluRay.FLAC2.0.x264-Clear",
        "crf",
        "18,19,20",
        ["aq085:aq-strength=0.85", "deblock:extra=--deblock -4:-4"],
      ),
    ).toEqual([
      "queue",
      "addtest",
      "D:\\films\\_work\\ep3.mkv.1080p.BluRay.FLAC2.0.x264-Clear",
      "--test-mode",
      "crf",
      "--test-value",
      "18,19,20",
      "--variant",
      "aq085:aq-strength=0.85",
      "--variant",
      "deblock:extra=--deblock -4:-4",
      "--no-start",
    ]);
    expect(buildQueueAddTestArgs("E:\\films\\ep.mkv", "bitrate", "11950", [])).toEqual([
      "queue",
      "addtest",
      "E:\\films\\ep.mkv",
      "--test-mode",
      "bitrate",
      "--test-value",
      "11950",
      "--no-start",
    ]);
  });

  it("shows an unsaved CRF override in the preflight without changing the film", () => {
    const film = { encodeRc: "crf" as const, encodeCrf: 20 };
    expect(previewEncodeCrf(film, 21.5)).toEqual({ encodeRc: "crf", encodeCrf: 21.5 });
    expect(previewEncodeCrf(film, 21.5)).not.toBe(film);
    expect(film.encodeCrf).toBe(20);
    expect(previewEncodeCrf({ encodeRc: "2pass", encodeCrf: null }, 21.5)).toEqual({
      encodeRc: "2pass",
      encodeCrf: null,
    });
    expect(previewEncodeCrf(film, undefined)).toBe(film);
  });

  it("recognizes only an actual queue runner as the active queue process", () => {
    expect(
      isQueueRunnerJob({
        action: "queue",
        cmd: 'python.exe D:\\films\\_tools\\film.py queue run --steps encode',
      }),
    ).toBe(true);
    expect(
      isQueueRunnerJob({
        action: "queue",
        cmd: 'python.exe D:\\films\\_tools\\film.py queue add film --no-start',
      }),
    ).toBe(false);
    expect(
      isQueueRunnerJob({ action: "encode", cmd: "python.exe film.py queue run" }),
    ).toBe(false);
    expect(
      isQueueRunnerForEngine(
        { action: "queue", cmd: 'python.exe "D:\\films\\_tools\\film.py" queue run --steps encode' },
        "D:\\films\\_tools\\film.py",
      ),
    ).toBe(true);
    expect(
      isQueueRunnerForEngine(
        { action: "queue", cmd: 'python.exe "E:\\old\\_tools\\film.py" queue run --steps encode' },
        "D:\\films\\_tools\\film.py",
      ),
    ).toBe(false);
  });
});

describe("subtitle SDH marker", () => {
  it("adds and removes the SDH suffix without doubling it", () => {
    expect(hasSdhMarker("English SDH")).toBe(true);
    expect(hasSdhMarker("English (Signs)")).toBe(false);
    expect(setSdhMarker("English", true)).toBe("English SDH");
    expect(setSdhMarker("English SDH", false)).toBe("English");
    expect(setSdhMarker("English (SDH)", false)).toBe("English");
    expect(setSdhMarker("", true)).toBe("SDH");
    expect(setSdhMarker("English SDH", true)).toBe("English SDH");
  });
});

describe("audio defaults form round-trip", () => {
  const values: AudioDefaultsValues = {
    schema: 1,
    tiers: {
      compact: { main_7_1: 1280, main_3_0_6_1: 768, main_1_0_2_0: 256 },
      transparent: { main_7_1: 1536, main_3_0_6_1: 1024, main_1_0_2_0: 384 },
    },
    main_stereo_engine: "flac",
    main_surround_engine: "dee",
    object_audio: "atmos",
    commentary_aac: 128,
  };

  it("converts values to form strings and back", () => {
    const form = formFromAudioDefaults(values);
    expect(form).toMatchObject({
      compact71: "1280",
      compactSurround: "768",
      compactStereo: "256",
      transparent71: "1536",
      transparentSurround: "1024",
      transparentStereo: "384",
      commentaryAac: "128",
      mainStereo: "flac",
      mainSurround: "dee",
      objectAudio: "atmos",
    });
    const parsed = valuesFromAudioDefaultsForm(form);
    expect(parsed.error).toBeNull();
    expect(parsed.values).toEqual(values);
    expect(parsed.values && sameAudioDefaults(parsed.values, values)).toBe(true);
  });

  it("rejects out-of-range bitrates and unknown engines", () => {
    const form = formFromAudioDefaults(values);
    const tooHigh = valuesFromAudioDefaultsForm({ ...form, compact71: "99999" });
    expect(tooHigh.values).toBeNull();
    expect(tooHigh.error).toContain("Compact 7.1");
    const badEngine = valuesFromAudioDefaultsForm({ ...form, mainStereo: "dee-magic" });
    expect(badEngine.values).toBeNull();
    expect(badEngine.error).toContain("1.0/2.0");
    const notWhole = valuesFromAudioDefaultsForm({ ...form, commentaryAac: "128.5" });
    expect(notWhole.values).toBeNull();
  });
});

describe("extra encoder flags", () => {
  it("reads and replaces both --flag value and --flag=value forms", () => {
    const extra = '--crf 20 --aq-mode=3 --preset "very slow" --psy-rd 1.1:0.0';
    expect(readFlagValue(extra, "--crf")).toBe("20");
    expect(readFlagValue(extra, "--aq-mode")).toBe("3");
    expect(readFlagValue(extra, "--psy-rd")).toBe("1.1:0.0");
    expect(readFlagValue(extra, "--preset")).toBe("very slow");
    expect(writeFlagValue(extra, "--crf", "19.5")).toBe(
      '--aq-mode=3 --preset "very slow" --psy-rd 1.1:0.0 --crf 19.5',
    );
    expect(writeFlagValue("--preset slow", "--crf", "20")).toBe("--preset slow --crf 20");
    expect(writeFlagValue("--crf 20 --preset slow", "--crf", "")).toBe("--preset slow");
  });

  it("toggles house-disabled flags via enable/disable flags", () => {
    const spec = TOGGLE_FIELDS.find((field) => field.key === "no-sao");
    expect(spec).toBeDefined();
    if (!spec) return;
    expect(toggleEnabled("", spec)).toBe(true);
    expect(toggleEnabled("--sao", spec)).toBe(false);
    expect(setToggleEnabled("--preset slow", spec, true)).toBe("--preset slow");
    expect(setToggleEnabled("--preset slow --no-sao", spec, false)).toBe("--preset slow --sao");
    expect(setToggleEnabled("--preset slow --sao", spec, true)).toBe("--preset slow");
  });

  it("flags blocked and warning extra flags", () => {
    const blocked = validateExtraFlags("--pass 1 --output out.hevc");
    expect(blocked.errors.length).toBeGreaterThan(0);
    expect(validateExtraFlags("--aq-mode 3 --aq-mode 4")).toEqual({
      errors: [],
      warnings: [],
    });
    const warned = validateExtraFlags("--sao --preset slow");
    expect(warned.errors).toEqual([]);
    expect(warned.warnings.length).toBeGreaterThan(0);
  });
});

describe("tracker parsing and slow.pics links", () => {
  const databaseText = JSON.stringify({
    schema: 1,
    updatedAt: "2026-12-19T10:00:00.000Z",
    entries: [
      {
        id: "Film.A.2024",
        name: "Film.A.2024",
        title: "Film A",
        year: "2024",
        slowpics: ["https://slow.pics/c/abc"],
        description: "first",
        firstSeenAt: "2026-12-19T10:00:00.000Z",
      },
      {
        id: "Film.B.2025",
        name: "Film.B.2025",
        title: "Film B",
        year: "2025",
        description: "second",
        firstSeenAt: "2026-12-19T10:00:00.000Z",
      },
    ],
  });

  it("round-trips the tracker database through JSON", () => {
    const database = parseTrackerDatabase(databaseText);
    expect(database.entries.map((entry) => entry.id)).toEqual(["Film.A.2024", "Film.B.2025"]);
    expect(database.entries[0].slowpics).toEqual(["https://slow.pics/c/abc"]);
    const roundTrip = parseTrackerDatabase(serializeTrackerDatabase(database));
    expect(roundTrip.entries).toEqual(database.entries);
  });

  it("adds a slow.pics link once and only to the matching entry", () => {
    const database = parseTrackerDatabase(databaseText);
    const now = "2026-12-20T01:00:00.000Z";
    const updated = addTrackerSlowpicsLink(database, "Film.B.2025", "https://slow.pics/c/xyz/", now);
    expect(updated.entries[1].slowpics).toEqual(["https://slow.pics/c/xyz"]);
    expect(updated.entries[0].slowpics).toEqual(["https://slow.pics/c/abc"]);
    expect(updated.updatedAt).toBe(now);
    expect(addTrackerSlowpicsLink(updated, "Film.B.2025", "https://slow.pics/c/xyz", now)).toBe(
      updated,
    );
    expect(addTrackerSlowpicsLink(database, "Missing", "https://slow.pics/c/xyz", now)).toBe(
      database,
    );
    expect(() => parseTrackerDatabase("{not json")).toThrow();
  });
});
