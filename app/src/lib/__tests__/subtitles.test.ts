import { describe, expect, it } from "vitest";
import {
  SUBTITLE_FILE_SHARE_DEFAULT,
  SUBTITLE_FILE_SHARE_MAX,
  SUBTITLE_FILE_SHARE_MIN,
  clampSubtitleFileShare,
  hasSdhMarker,
  isEnglishSubtitle,
  setSdhMarker,
  sortSubtitleOrder,
  subtitleFlexColumnWidths,
} from "../subtitles";

describe("subtitle sorting", () => {
  const tracks = [
    { name: "Spanish (Spain)", lang: "es-ES", file: "subs/es-ES.srt" },
    { name: "Spanish (Latin America)", lang: "es-419", file: "subs/es-419.srt" },
    { name: "Spanish (Castillian)", lang: "es-ES", file: "subs/custom.srt" },
    { name: "German", lang: "de", file: "subs/de.srt" },
    { name: "English", lang: "en-US", file: "subs/en-US.srt" },
    { name: "English", lang: "en-GB", file: "subs/en-GB.srt" },
  ];

  it("sorts by the displayed Name, not the language code or file", () => {
    const names = sortSubtitleOrder(tracks).map((index) => tracks[index].name);
    expect(names).toEqual([
      "English",
      "English",
      "German",
      "Spanish (Castillian)",
      "Spanish (Latin America)",
      "Spanish (Spain)",
    ]);
    expect(sortSubtitleOrder(tracks).slice(0, 2)).toEqual([5, 4]);
    expect(sortSubtitleOrder(tracks, "desc")).toEqual([4, 5, 0, 1, 2, 3]);
    expect(sortSubtitleOrder(tracks, "desc").map((index) => tracks[index].name)).toEqual([
      "English",
      "English",
      "Spanish (Spain)",
      "Spanish (Latin America)",
      "Spanish (Castillian)",
      "German",
    ]);
  });

  it("pins English first in both directions by language tag or English display name", () => {
    const entries = [
      { name: "Danish", lang: "dan" },
      { name: "Dutch", lang: "nl-NL" },
      { name: "English", lang: "en-GB" },
      { name: "English SDH", lang: "eng" },
      { name: "English (Signs)", lang: "und" },
      { name: "Spanish (Spain)", lang: "es-ES" },
      { name: "Zulu", lang: "zul" },
    ];
    expect(entries.map(isEnglishSubtitle)).toEqual([false, false, true, true, true, false, false]);
    expect(sortSubtitleOrder(entries, "asc").map((index) => entries[index].name)).toEqual([
      "English",
      "English (Signs)",
      "English SDH",
      "Danish",
      "Dutch",
      "Spanish (Spain)",
      "Zulu",
    ]);
    expect(sortSubtitleOrder(entries, "desc").map((index) => entries[index].name)).toEqual([
      "English SDH",
      "English (Signs)",
      "English",
      "Zulu",
      "Spanish (Spain)",
      "Dutch",
      "Danish",
    ]);
  });

  it("is case-insensitive, numeric-aware, and falls back to language when Name is empty", () => {
    const names = [
      { name: "portuguese (Brazil) 10", lang: "pt-BR" },
      { name: "Portuguese (Brazil) 2", lang: "pt-BR" },
      { name: "", lang: "tur" },
      { name: "DANISH", lang: "dan" },
      { name: "", lang: "ara" },
    ];
    expect(sortSubtitleOrder(names).map((index) => names[index].name || names[index].lang)).toEqual([
      "ara",
      "DANISH",
      "Portuguese (Brazil) 2",
      "portuguese (Brazil) 10",
      "tur",
    ]);
  });
});

describe("SDH marker", () => {
  it("adds and removes the marker without touching the rest of the name", () => {
    expect(setSdhMarker("English", true)).toBe("English SDH");
    expect(setSdhMarker("English SDH", false)).toBe("English");
    expect(hasSdhMarker("English SDH")).toBe(true);
  });
});

describe("resizable subtitle columns", () => {
  it("clamps the File / source share to keep both flexible columns usable", () => {
    expect(clampSubtitleFileShare(0.6)).toBe(0.6);
    expect(clampSubtitleFileShare(0.1)).toBe(SUBTITLE_FILE_SHARE_MIN);
    expect(clampSubtitleFileShare(0.9)).toBe(SUBTITLE_FILE_SHARE_MAX);
    expect(clampSubtitleFileShare(Number.NaN)).toBe(SUBTITLE_FILE_SHARE_DEFAULT);
  });

  it("splits the flexible table width only between File / source and Name", () => {
    expect(subtitleFlexColumnWidths(696, 0.52)).toEqual({ file: 361.92, name: 334.08 });
    expect(subtitleFlexColumnWidths(1156, 0.52)).toEqual({ file: 601.12, name: 554.88 });
    expect(subtitleFlexColumnWidths(414, 0.25)).toEqual({ file: 103.5, name: 310.5 });
    expect(subtitleFlexColumnWidths(1156, 0.75)).toEqual({ file: 867, name: 289 });
  });

  it("defaults to giving File / source more room and Name less", () => {
    expect(SUBTITLE_FILE_SHARE_DEFAULT).toBe(0.6);
    expect(subtitleFlexColumnWidths(682, SUBTITLE_FILE_SHARE_DEFAULT)).toEqual({
      file: 409.2,
      name: 272.8,
    });
    // A compact 744px table still leaves a usable auto-name column.
    expect(subtitleFlexColumnWidths(378, SUBTITLE_FILE_SHARE_DEFAULT).name).toBeGreaterThanOrEqual(150);
  });
});
