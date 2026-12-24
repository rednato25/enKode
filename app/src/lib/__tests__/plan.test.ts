import { describe, expect, it } from "vitest";
import { planFields, translateEngineText } from "../plan";

const englishPlan = [
  "================================",
  "Test Film (2024)",
  "================================",
  "source: F:\\Downloads\\Test.Film.2024.mkv",
  "video: x264, 8-bit",
  "resize: 1920x1080 from 3840x2160",
  "crop: 0,0,42,42",
  "bake: no",
  "tier: transparent",
  "x265: CRF 19",
  "tune: aq-mode=3, aq-strength=0.8",
  "qpfile: qpfile.txt",
  "",
  "audio:",
  "  [0] DTS-HD MA 5.1 -> DD+ 5.1 1024 kb/s | Track Name: Original Mix",
  "  description: swe / DD+ 5.1 / Original Mix",
  "steps:",
  "  film test 18,19,20    sample tests",
  "  film encode --crf 19    encode",
  "  This note is translated: recomandat de teste",
  "",
  "---- tests (film test) ----",
  "crf_18 18000 18.0 19.0 20.0 0.85 92.50 87.10",
  "[CRF result]",
  "CRF 18.5 -> for the full film ~19000 kb/s, QP B ~19.0, ratio ~1.02",
].join("\n");

const legacyPlan = [
  "================================",
  "Film Vechi (2001)",
  "================================",
  "sursa: F:\\Vechi.mkv",
  "video: x264, 8-bit",
  "resize: 1920x1080 din 3840x2160",
  "crop: 0,0,0,0",
  "bake: nu",
  "tier: compact",
  "x264: 2-pass 11950",
  "tune: aq-mode=3",
  "qpfile: qpfile.txt",
  "",
  "audio:",
  "  [0] DTS-HD MA 5.1 -> DEE 5.1 1024 kb/s | Track Name: Original Mix",
  "  descriere: swe / DD+ 5.1",
  "pasii:",
  "  film test 18,19,20    alege",
].join("\n");

describe("planFields", () => {
  it("reads the settings above the track list", () => {
    const plan = planFields(englishPlan);
    expect([...plan.keys()]).toEqual(["Source", "Video", "Resize", "Crop", "Bake", "Tier", "Encode", "Tune", "qpfile"]);
    expect(plan.get("Source")).toBe("F:\\Downloads\\Test.Film.2024.mkv");
    expect(plan.get("Encode")).toBe("CRF 19");
  });

  it("reads Romanian plans", () => {
    expect(planFields(legacyPlan).get("Resize")).toBe("1920x1080 from 3840x2160");
    expect(planFields(legacyPlan).get("Encode")).toBe("2-pass 11950");
  });

  it("is empty without a plan", () => expect(planFields(null).size).toBe(0));
});

describe("translateEngineText", () => {
  it("translates legacy engine phrases and middle-dot separators", () => {
    expect(translateEngineText("recomandat de teste")).toBe("recommended by tests");
    expect(translateEngineText("7.1 · 5.1 · ratio")).toBe("7.1, 5.1, ratio");
  });

  it("leaves English text and technical identifiers alone", () => {
    expect(translateEngineText("film encode --crf 19.0")).toBe("film encode --crf 19.0");
    expect(translateEngineText("descriere.txt")).toBe("descriere.txt");
  });
});
