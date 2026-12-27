import { describe, expect, it } from "vitest";
import { AUDIO_SOURCE_EXTENSIONS, addedDelayLabel, isAudioSourceFile } from "../audioFiles";

describe("audio file picker", () => {
  it("shows video and raw audio files from eac3to", () => {
    for (const extension of ["mkv", "m2ts", "mka", "flac", "wav", "w64", "ac3", "eac3", "dts", "dtshd", "dtsma", "dts-hd", "thd", "thd+ac3", "mlp", "m4a", "aac"]) {
      expect(AUDIO_SOURCE_EXTENSIONS).toContain(extension);
    }
  });

  it("recognises eac3to names such as movie.mkv_2-chi.dtshd and keeps other files out", () => {
    expect(isAudioSourceFile("F:\\Torrents\\Shanghai.Blues.mkv_2-chi.dtshd")).toBe(true);
    expect(isAudioSourceFile("D:\\extract\\track.FLAC")).toBe(true);
    expect(isAudioSourceFile("D:\\extract\\movie.thd+ac3")).toBe(true);
    expect(isAudioSourceFile("D:\\extract\\movie.dtsma")).toBe(true);
    expect(isAudioSourceFile("D:\\extract\\movie.sup")).toBe(false);
    expect(isAudioSourceFile("D:\\extract\\poster.jpg")).toBe(false);
    expect(isAudioSourceFile("D:\\extract\\dtshd")).toBe(false);
  });

  it("shows the kept timestamp offset of an added track", () => {
    expect(addedDelayLabel(12314)).toBe("+12.314 s");
    expect(addedDelayLabel(2000)).toBe("+2.0 s");
    expect(addedDelayLabel(-250)).toBe("−0.250 s");
    expect(addedDelayLabel(0)).toBe("");
    expect(addedDelayLabel(undefined)).toBe("");
  });
});
