import { describe, expect, it } from "vitest";
import { buildReport, issueUrl, sanitize, type Privacy } from "../problemReport";

const PRIVACY: Privacy = {
  home: "C:\\Users\\Maria",
  user: "Maria",
  host: "MARIA-PC",
  workDir: "D:\\My Films\\_work",
  toolsDir: "D:\\My Films\\tools",
  secrets: ["0123abcdef4567"],
  groups: ["MYGRP"],
  films: [["The.Long.Road.1970.1080p.BluRay.FLAC2.0.x264-MYGRP", "The Long Road", "The Long Road 1970 REMUX", "Road Box"]],
  hideNames: true,
};
const clean = (text: string, patch: Partial<Privacy> = {}) => sanitize(text, { ...PRIVACY, ...patch });

describe("sanitize", () => {
  it.each([
    ["written: D:\\My Films\\_work\\The.Long.Road.1970.1080p.BluRay.FLAC2.0.x264-MYGRP\\film.json", "written: <work>\\Film-1\\film.json"],
    ['"D:\\\\My Films\\\\tools\\\\film.py" encode', '"<tools>\\\\film.py" encode'],
    ["d:/my films/_work/x", "<work>/x"],
    ["C:\\Users\\Maria\\Videos\\a.txt", "<home>\\Videos\\a.txt"],
    ["E:\\Secret Place\\More\\notes.txt", "<path>\\notes.txt"],
    ["\\\\nas\\share\\films\\notes.txt", "<path>\\notes.txt"],
    ["see /mnt/disk/films/notes.txt", "see <path>/notes.txt"],
    ["the long road (1970)", "Film-1 (1970)"],
    ["subs/L'autre route.fr-acc.srt", "subs/<file>.fr-acc.srt"],
    ["3. 1920x816  Other.Film.AKA.Name.1970.1080p.BluRay.x264-THEM.mkv: ok", "3. 1920x816  <release>.mkv: ok"],
    ["(may take a while): Other film 2 part 1970 1080p X264-them.mkv", "(may take a while): <release>.mkv"],
    ["row written: El.a\uFFFDo.1972.1080p.BluRay.x264-MYGRP (transparent)", "row written: <release> (transparent)"],
    ["x264-MYGRP and -MYGRPv2", "x264-GROUP and -GROUPv2"],
    ["MARIA said maria@example.com on MARIA-PC", "<user> said <email> on <pc>"],
    ["https://user:pw@tracker.example/announce/abc?key=1 x", "https://tracker.example/… x"],
    ["key 0123abcdef4567 from 192.168.1.20", "key <key> from <address>"],
  ])("%s", (text, expected) => {
    expect(clean(text)).toBe(expected);
  });

  it("keeps what explains the problem", () => {
    const text = [
      "ERROR: mkvmerge failed (2): 'fr-acc' is not a valid IETF BCP 47/RFC 5646 language tag in '--language 0:fr-acc'.",
      "x265 4.3+22+73, FFmpeg n9.1, 1920x1038, 23.976 fps, CRF 18.6",
      "video.264 sample_01.mkv crf_18.3.mkv tests/progress.json 12/24/2026 05:46:18",
      "encode x264 [####------------] 1600/138608 1.2% | remaining 1:35:28",
    ].join("\n");
    expect(clean(text)).toBe(text);
  });

  it("leaves film names when asked, but never the places", () => {
    expect(clean("D:\\My Films\\_work\\The Long Road\\video.264", { hideNames: false })).toBe("<work>\\The Long Road\\video.264");
  });

  it("a short or empty name does not eat the text", () => {
    expect(clean("It is what it is", { films: [["It", "", "  "]], user: "", host: "" })).toBe("It is what it is");
  });
});

describe("the report", () => {
  const input = {
    description: "The mux of The Long Road failed on D:\\My Films\\_work",
    subject: { label: "Encode", reason: "mux failed", exitCode: "1" },
    log: Array.from({ length: 400 }, (_, index) => `line ${index} C:\\Users\\Maria\\x ${"[####] ".repeat(6)}`).join("\n"),
    app: "0.9.9",
    engine: "0.9.9 abc1234",
    engineIssues: [],
    system: { os: "Windows 11", cpu: "CPU", memoryGb: 32, home: "", user: "", host: "" },
    film: ["Film: x264"],
    tools: [],
  };

  it("has the facts, the end of the log, and nothing personal", () => {
    const report = buildReport(input, PRIVACY);
    expect(report).toContain("The mux of Film-1 failed on <work>");
    expect(report).toContain("enKode 0.9.9, engine 0.9.9 abc1234");
    expect(report).toContain("line 399");
    expect(report).not.toContain("line 200 ");
    expect(report).not.toMatch(/maria|my films|long road|mygrp/i);
  });

  it("makes an address a browser takes, also for a long log", () => {
    const url = issueUrl("mux failed", buildReport(input, PRIVACY));
    expect(url.length).toBeLessThanOrEqual(6000);
    expect(decodeURIComponent(url)).toContain("Paste it here with Ctrl+V");
    expect(issueUrl("t", "short")).toBe("https://github.com/rednato25/enKode/issues/new?title=t&body=short");
  });
});