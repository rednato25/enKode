import { describe, expect, it } from "vitest";
import type { SubtitleTrackData } from "../../data/types";
import {
  detectOrigin,
  isOriginMatch,
  isRetailOrigin,
  knownOrigin,
  ORIGIN_OPTIONS,
  originOptions,
  releaseOfFile,
  releaseOfSource,
  searchOrigins,
} from "../subtitleOrigin";

describe("detectOrigin", () => {
  it.each([
    ["subs/Army.of.Shadows.1969.iT.WEB.da.srt", "iTunes"],
    ["subs/Army.of.Shadows.1969.MUBI.WEB.nl.srt", "MUBI"],
    ["subs/Army.of.Shadows.1969.CNBO.WEB.el.srt", "Cinobo"],
    ["subs/Army.of.Shadows.1969.FLMN.WEB.pt-PT.srt", "Filmin"],
    ["subs/Le.Havre.2011.RKTN.WEB.en-US.srt", "Rakuten TV"],
    ["subs/synced/Le.Havre.2011.NF.WEB.da.srt", "Netflix"],
    ["subs\\Captain.Fantastic.2016.A3P.WEB.es-ES[sdh].srt", "atresplayer"],
    ["subs/La.classe.ouvriere.va.au.paradis.1971.AMZN.WEB-DL-ZZaZZ.fr.srt", "Amazon"],
    ["subs/Strafpark.1971.German.DVDRip.Retail.de.srt", "Retail"],
    ["subs/Film.2020.CRIT.WEB.en.srt", "Criterion Channel"],
    ["subs/Film.2020.VUDU.WEB.en.srt", "Fandango at Home"],
    ["subs/Film.2020.iP.WEB-DL.en.srt", "BBC iPlayer"],
    ["subs/Film.2020.35MM.WEB.pl.srt", "35mm.online"],
    ["subs/Film.2020.RED.WEB.en.srt", "YouTube Premium"],
  ])("%s is from %s", (file, origin) => expect(detectOrigin(file)).toBe(origin));

  it.each([
    "subs/Árnyékhadsereg.hu.srt",
    "subs/en.srt",
    "",
    // Named after the release they were timed to.
    "subs/Army.Of.Shadows.1969.FRENCH.1080p.BluRay.H264.AAC-VXT@ventura.ro.srt",
    "subs/Captain.Fantastic.2016.1080p.AMZN.WEB-DL.DDP5.1.H.264-Kitsune.ro.srt",
    "subs/Roger & Me (1989) 1080p WEB-DL AAC2.0 H.264-TrollHD.ro.srt",
    // Not a service.
    "subs/Film.2020.IT.WEB.srt",
    "subs/Film.2020.constructor.WEB.en.srt",
    "subs/Max.2015.en.srt",
    // Words of a title, not codes.
    "subs/Three.Colours.Red.WEB.en.srt",
    "subs/Apocalypse.Now.WEB.en.srt",
  ])("says nothing about %s", (file) => expect(detectOrigin(file)).toBe(""));
});

describe("isRetailOrigin", () => {
  it("knows services and discs, in any case and in a list", () => {
    for (const name of ["iTunes", "netflix", "Blu-ray", "iTunes, MUBI"]) expect(isRetailOrigin(name)).toBe(true);
    for (const name of ["", "subs.ro", "iTunes, subs.ro"]) expect(isRetailOrigin(name)).toBe(false);
  });
  it("suggests each name once", () => expect(new Set(ORIGIN_OPTIONS.map(({ value }) => value)).size).toBe(ORIGIN_OPTIONS.length));
});

describe("releaseOfFile", () => {
  it.each([
    ["subs/Army.Of.Shadows.1969.FRENCH.1080p.BluRay.H264.AAC-VXT@ventura.ro.srt", "Army.Of.Shadows.1969.FRENCH.1080p.BluRay.H264.AAC-VXT@ventura"],
    ["subs/Roger & Me (1989) 1080p WEB-DL AAC2.0 H.264-TrollHD.ro.srt", "Roger & Me (1989) 1080p WEB-DL AAC2.0 H.264-TrollHD"],
    ["subs/Le.Havre.2011.CC.BluRay.1080p.x264.DDP.5.1-CMCT.chi.2.sup", "Le.Havre.2011.CC.BluRay.1080p.x264.DDP.5.1-CMCT"],
    ["subs/Blues.1984.2160p.HEVC-DStudio.mkv_5-chi.zh-Hans.sup", "Blues.1984.2160p.HEVC-DStudio"],
    ["subs/Film.1971.1080p.BluRay.x264-GRP.en.sdh.srt", "Film.1971.1080p.BluRay.x264-GRP"],
    ["subs/Film.1971.1080p.BluRay.x264-GRP.en-US[sdh].srt", "Film.1971.1080p.BluRay.x264-GRP"],
    ["subs/Film.1969.iT.WEB.da.srt", ""],
    ["subs/en.srt", ""],
  ])("%s -> %s", (file, release) => expect(releaseOfFile(file)).toBe(release));
});

describe("origins of a film", () => {
  const track = (file: string, extra: Partial<SubtitleTrackData> = {}): SubtitleTrackData => ({
    index: 0, file, lang: "eng", name: "English", default: false, forced: false, enabled: true, ...extra,
  });
  const fan = track("subs/Film.1969.1080p.BluRay.x264-FAN.ro.srt");
  const film = {
    path: "E:\\work\\Film.1969.1080p.BluRay.x264-Own",
    sourcePath: "F:\\Torrents\\Film.1969.REMUX.AVC-LM.mkv",
    subs: [track("", { srcId: 3 }), fan, track("subs/Film.1969.1080p.BluRay.x264-Own.en.srt"), track("subs/a.srt", { origin: "A friend" })],
  };

  it("names the source of a source track, and no release for a file", () => {
    expect(knownOrigin(film.subs[0], film)).toBe("Film.1969.REMUX.AVC-LM");
    expect(knownOrigin(fan, film)).toBe("");
    expect(releaseOfSource("F:\\Film 1969 Blu-ray\\BDMV\\STREAM\\00001.m2ts")).toBe("Film 1969 Blu-ray");
  });

  it("offers the release of the file first and never the encode itself", () => {
    expect(originOptions(film, fan).slice(0, 4).map(({ value }) => value)).toEqual([
      "Film.1969.1080p.BluRay.x264-FAN", "Film.1969.REMUX.AVC-LM", "A friend", "subs.ro",
    ]);
  });

  it.each([["nf", "Netflix"], ["netf", "Netflix"], ["max", "Max"], ["jhs", "JioHotstar"], ["subs", "subs.ro"]])(
    "finds %s",
    (text, first) => expect(searchOrigins(ORIGIN_OPTIONS, text)[0].value).toBe(first),
  );
  it("takes a result only when the text begins it", () => {
    expect(isOriginMatch({ value: "Netflix", detail: "NF" }, "nf")).toBe(true);
    expect(isOriginMatch({ value: "subs.ro" }, "ro")).toBe(false);
  });
});
