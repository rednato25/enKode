import { describe, expect, it } from "vitest";
import type { Film } from "../../data/types";
import { parseBbcode } from "../bbcode";
import {
  addLinks,
  draftFromResult,
  formatProvides,
  inferNoteSection,
  insertRow,
  linksFromText,
  mergeDraft,
  moveNoteToSection,
  moveRow,
  newNote,
  newSource,
  noteInsertIndex,
  noteSectionFor,
  parseProvides,
  removeRow,
  renumberNotes,
  resetRow,
  sameContent,
  sourceGroup,
  sourceName,
  toggleProvides,
  toPayload,
  updateRow,
} from "../description";
import { descriptionStage, filmGroup, formWarnings, missingParts, noteTextWarnings, subtitleNotes } from "../descriptionHints";
import { composeText, proofLines, updateNumbers } from "../descriptionText";
import { describeResult, descriptionText } from "../../test/describeFixture";

const result = describeResult();
const base = draftFromResult(result);

describe("provides", () => {
  it.each([
    ["Video, audio, subtitles and chapters", ["Video", "Audio", "Subtitles", "Chapters"], ""],
    ["Subtitles, comparisons", ["Subtitles", "Comparisons"], ""],
    ["Chapter names", [], "Chapter names"],
    ["Video and commentary track", ["Video"], "commentary track"],
    ["", [], ""],
  ])("reads %j", (text, known, other) => {
    expect(parseProvides(text)).toEqual({ known, other });
  });

  it("writes the engine's wording", () => {
    expect(formatProvides(["Chapters", "Video", "Audio", "Subtitles"])).toBe("Video, audio, subtitles and chapters");
    expect(toggleProvides("Subtitles", "Comparisons")).toBe("Subtitles and comparisons");
    expect(toggleProvides("Subtitles", "Subtitles")).toBe("");
    expect(toggleProvides("Chapter names", "Video")).toBe("Video and Chapter names");
  });
});

describe("names and links", () => {
  it.each([
    ["F:\\Downloads\\Homecoming 1 1970 1080p X264 AAC-mHDgz.mkv", "Homecoming 1 1970 1080p X264 AAC-mHDgz", "mHDgz"],
    ['"F:\\x\\Film.1990-LK@GRPB.mkv"', "Film.1990-LK@GRPB", "LK@GRPB"],
    ["iTunes, MUBI", "iTunes, MUBI", ""],
    ["Film.2160p.DTS-HD", "Film.2160p.DTS-HD", ""],
    ["anonymous @MTTP", "anonymous @MTTP", ""],
  ])("%s", (value, name, group) => {
    expect(sourceName(value)).toBe(name);
    expect(sourceGroup(value)).toBe(group);
  });

  it("finds links and keeps BBCode titles", () => {
    expect(linksFromText("https://slow.pics/c/AAA/ and [url=https://slow.pics/c/BBB][b]Source vs X[/b][/url]")).toEqual([
      { url: "https://slow.pics/c/BBB", title: "Source vs X" },
      { url: "https://slow.pics/c/AAA", title: "" },
    ]);
    expect(linksFromText("nothing here")).toEqual([]);
  });

  it("fills the row that has no link first, and never adds a link twice", () => {
    const next = addLinks(base, [
      { url: "https://slow.pics/c/one", title: "" },
      { url: "https://slow.pics/c/two", title: "" },
      { url: "https://slow.pics/c/three", title: "Mine" },
    ]);
    expect(next.comps.map(({ title, url }) => [title, url])).toEqual([
      ["Source vs Encode", "https://slow.pics/c/one"],
      ["Source vs Encode vs GRP", "https://slow.pics/c/two"],
      ["Mine", "https://slow.pics/c/three"],
    ]);
  });
});

describe("composeText gives the engine's text", () => {
  it("is unchanged without edits", () => {
    expect(composeText(result.text, base, base)).toBe(result.text);
  });

  it("writes edited, added, hidden and reordered rows", () => {
    let draft = insertRow(base, "sources", newSource(base, { name: "iTunes", provides: "Subtitles", credit: "alice" }));
    draft = updateRow(draft, "sources", "remux", { credit: "LHD!" });
    draft = updateRow(draft, "notes", "qpfile", { hidden: true });
    draft = insertRow(draft, "notes", newNote(" English  subtitles OCR-ed from Source 1. ", "subtitles"), 1);
    draft = moveRow(draft, "sources", draft.sources[2].uid, 0);
    expect(composeText(result.text, base, draft)).toBe(
      descriptionText({
        sources: [
          "[*][b]Source 1:[/b] [color=#B4C0CC]iTunes[/color] (Subtitles) - thanks alice!",
          "[*][b]Source 2:[/b] [color=#B4C0CC]Film.1990.REMUX-LHD[/color] (Video, audio, subtitles and chapters) - thanks LHD!",
          "[*][b]Source 3:[/b] [color=#B4C0CC]Film.1990.x264-GRP[/color] (Comparisons) - thanks GRP!",
        ],
        comps: ["[color=#e74c3c]▼[/color] [url=https://slow.pics/c/one]Source vs Encode[/url] [color=#e74c3c]▼[/color]"],
        notes: [
          "[*]Chapters included from source.",
          "[*]English subtitles OCR-ed from Source 1.",
          "[*]AUDIO 1 stayed untouched (lossy source).",
        ],
      }),
    );
  });

  it("removes an empty section with its heading, and adds one back", () => {
    const none = updateRow(base, "comps", "comp-1", { hidden: true });
    const without = descriptionText({ comps: [] });
    expect(composeText(result.text, base, none)).toBe(without);
    expect(composeText(without, none, base)).toBe(result.text);
  });

  const plain = "[color=#e74c3c]▼[/color] [url=https://slow.pics/c/one]Source vs Encode[/url] [color=#e74c3c]▼[/color]";
  const reupscaled = "[color=#3498db]◆[/color] [url=https://slow.pics/c/reupscaled]Reupscaled Downscale[/url] [color=#3498db]◆[/color]";
  const deinterlace = "[color=#9b59b6]↕[/color] [url=https://slow.pics/c/deinterlace]Deinterlace QTGMC vs raw[/url] [color=#9b59b6]↕[/color]";
  const plots = "[color=#f1c40f]★[/color] [url=https://slow.pics/c/plots]Plots Source vs Encode[/url] [color=#f1c40f]★[/color]";
  const bitrate = "[color=#1abc9c]▲[/color] [url=https://slow.pics/c/bitrate]Bitrate Source vs Encode[/url] [color=#1abc9c]▲[/color]";

  it("keeps the engine-owned Plots and Bitrate proof links under COMPS", () => {
    const withProofs = descriptionText({ comps: [plain, plots, bitrate] });
    expect(proofLines(withProofs)).toEqual([plots, bitrate]);
    expect(composeText(withProofs, base, base)).toBe(withProofs);
    const edited = updateRow(base, "comps", "comp-1", { title: "Source vs Encode (edited)" });
    const next = composeText(withProofs, base, edited);
    expect(next).toBe(
      descriptionText({
        comps: ["[color=#e74c3c]▼[/color] [url=https://slow.pics/c/one]Source vs Encode (edited)[/url] [color=#e74c3c]▼[/color]", plots, bitrate],
      }),
    );
  });

  it("keeps the proof links when the last comparison is hidden, and adds a comparison before them", () => {
    const withProofs = descriptionText({ comps: [plain, plots, bitrate] });
    const withoutComps = updateRow(base, "comps", "comp-1", { hidden: true });
    expect(composeText(withProofs, base, withoutComps)).toBe(descriptionText({ comps: [plots, bitrate] }));
    const proofOnly = descriptionText({ comps: [plots, bitrate] });
    expect(composeText(proofOnly, withoutComps, base)).toBe(withProofs);
  });

  it("keeps series proof labels as the engine wrote them", () => {
    const episode = "[color=#f1c40f]★[/color] [url=https://slow.pics/c/ep1]Plots Source vs Encode Episode 1[/url] [color=#f1c40f]★[/color]";
    const withProof = descriptionText({ comps: [plain, episode] });
    expect(proofLines(withProof)).toEqual([episode]);
    expect(composeText(withProof, base, base)).toBe(withProof);
  });

  it("keeps the engine-owned Reupscaled Downscale proof link under COMPS", () => {
    const withProofs = descriptionText({ comps: [plain, reupscaled, plots, bitrate] });
    expect(proofLines(withProofs)).toEqual([reupscaled, plots, bitrate]);
    const edited = updateRow(base, "comps", "comp-1", { title: "Source vs Encode (edited)" });
    expect(composeText(withProofs, base, edited)).toBe(
      descriptionText({
        comps: ["[color=#e74c3c]▼[/color] [url=https://slow.pics/c/one]Source vs Encode (edited)[/url] [color=#e74c3c]▼[/color]", reupscaled, plots, bitrate],
      }),
    );
  });

  it("keeps the engine-owned Deinterlace proof link under COMPS", () => {
    const withProofs = descriptionText({ comps: [plain, deinterlace, reupscaled, plots, bitrate] });
    expect(proofLines(withProofs)).toEqual([deinterlace, reupscaled, plots, bitrate]);
    expect(composeText(withProofs, base, base)).toBe(withProofs);
    const edited = updateRow(base, "comps", "comp-1", { title: "Source vs Encode (edited)" });
    expect(composeText(withProofs, base, edited)).toBe(
      descriptionText({
        comps: ["[color=#e74c3c]▼[/color] [url=https://slow.pics/c/one]Source vs Encode (edited)[/url] [color=#e74c3c]▼[/color]", deinterlace, reupscaled, plots, bitrate],
      }),
    );
  });
});

describe("mergeDraft", () => {
  const server = (change: Parameters<typeof describeResult>[0]) => draftFromResult(describeResult(change));

  it("takes a captured link without losing edits", () => {
    let draft = updateRow(base, "sources", "remux", { credit: "me" });
    draft = insertRow(draft, "notes", newNote("mine"), 1);
    const next = mergeDraft(base, draft, server({ secondLink: "https://slow.pics/c/two" }));
    expect(next.comps[1].url).toBe("https://slow.pics/c/two");
    expect(next.sources[0].credit).toBe("me");
    expect(next.notes.map((row) => row.text)).toEqual([
      "AUDIO 1 stayed untouched (lossy source).",
      "mine",
      "Chapters included from source.",
      "Set IDR frames on chapters with QP file.",
    ]);
  });

  it("drops a generated row the engine dropped, but keeps it when it was edited", () => {
    const gone = { ...base, sources: base.sources.slice(0, 1) };
    expect(mergeDraft(base, base, gone).sources).toHaveLength(1);
    const edited = updateRow(base, "sources", "compare-1", { credit: "x" });
    expect(mergeDraft(base, edited, gone).sources.map((row) => row.credit)).toEqual(["LHD", "x"]);
  });

  it("does not bring back a row removed here", () => {
    const own = insertRow(base, "sources", { ...newSource(base, { name: "iTunes" }), uid: "user-1" });
    expect(mergeDraft(own, removeRow(own, "sources", "user-1"), own).sources).toHaveLength(2);
  });

  it("keeps the space being typed when the saved value comes back trimmed", () => {
    const typed = updateRow(base, "sources", "remux", { name: "Film " });
    const saved = updateRow(base, "sources", "remux", { name: "Film" });
    expect(mergeDraft(typed, typed, saved).sources[0].name).toBe("Film ");
  });

  it("keeps the order chosen here", () => {
    const moved = moveRow(base, "sources", "compare-1", 0);
    expect(mergeDraft(base, moved, base).sources.map((row) => row.id)).toEqual(["compare-1", "remux"]);
  });

  it("numbers own notes as the engine does and keeps their React keys", () => {
    const first = newNote("first");
    const second = newNote("second");
    const blank = newNote();
    const sent = { ...base, notes: [first, blank, second] };
    const now = { ...sent, notes: [first, blank, { ...second, text: "second, longer" }] };
    const saved = {
      ...base,
      notes: [
        { ...first, id: "custom-1", uid: "custom-1" },
        { ...second, id: "custom-2", uid: "custom-2" },
      ],
    };
    const next = mergeDraft(renumberNotes(sent, sent), renumberNotes(sent, now), saved);
    expect(next.notes.map(({ uid, id, text }) => [uid, id, text])).toEqual([
      [first.uid, "custom-1", "first"],
      [blank.uid, blank.id, ""],
      [second.uid, "custom-2", "second, longer"],
    ]);
  });
});

describe("payload", () => {
  it("sends the generated value it saw, skips blank rows and half-typed links", () => {
    let draft = insertRow(base, "sources", newSource(base));
    draft = updateRow(draft, "comps", "comp-1", { url: "slow.pi" });
    const payload = toPayload(insertRow(draft, "notes", newNote("mine")));
    expect(payload.sources).toHaveLength(2);
    expect(payload.sources[0].auto).toEqual({ name: "Film.1990.REMUX-LHD", provides: "Video, audio, subtitles and chapters", credit: "LHD" });
    expect(payload.comps[0]).not.toHaveProperty("url");
    expect(payload.notes[3]).toEqual({ key: "", text: "mine", section: "other", hidden: false, auto: null });
  });

  it("resets a row to the generated value", () => {
    const edited = updateRow(base, "sources", "remux", { name: "x", credit: "" });
    expect(sameContent(edited, base)).toBe(false);
    expect(sameContent(resetRow(edited, "sources", "remux"), base)).toBe(true);
  });
});

describe("note sections", () => {
  it("assigns generated notes to the section of their key", () => {
    expect(noteSectionFor("crop")).toBe("video");
    expect(noteSectionFor("video-share-e02")).toBe("video");
    expect(noteSectionFor("audio-1")).toBe("audio");
    expect(noteSectionFor("chapters")).toBe("other");
    expect(noteSectionFor("qpfile")).toBe("other");
    expect(noteSectionFor("custom-1")).toBe("other");
  });

  it("guesses a topic only for a legacy own note that clearly belongs to one section", () => {
    expect(inferNoteSection("English subtitles OCR-ed from Source 1.")).toBe("subtitles");
    expect(inferNoteSection("Audio track was downmixed from the 5.1 mix.")).toBe("audio");
    expect(inferNoteSection("Cropped and resized to the active picture.")).toBe("video");
    expect(inferNoteSection("REPACK: re-encoded with more B-Frames.")).toBe("other");
    expect(inferNoteSection("Audio and subtitles were both checked.")).toBe("other");
    const legacy = describeResult();
    legacy.model.notes.push({
      key: "custom-1",
      origin: "custom",
      auto: null,
      text: "English subtitles OCR-ed from Source 1.",
      hidden: false,
    });
    const notes = draftFromResult(legacy).notes;
    expect(notes[notes.length - 1].section).toBe("subtitles");
  });

  it("adds a note at the end of its section, before the later sections", () => {
    expect(base.notes.map((row) => [row.id, row.section])).toEqual([
      ["audio-1", "audio"],
      ["chapters", "other"],
      ["qpfile", "other"],
    ]);
    expect(noteInsertIndex(base.notes, "video")).toBe(0);
    expect(noteInsertIndex(base.notes, "audio")).toBe(1);
    expect(noteInsertIndex(base.notes, "subtitles")).toBe(1);
    expect(noteInsertIndex(base.notes, "other")).toBe(3);
  });

  it("moves only an own note, between the rows of its new section", () => {
    const own = newNote("French subtitles from Source 2.", "subtitles");
    let draft = insertRow(base, "notes", own, noteInsertIndex(base.notes, "subtitles"));
    expect(draft.notes.map((row) => row.section)).toEqual(["audio", "subtitles", "other", "other"]);
    draft = moveNoteToSection(draft, own.uid, "video");
    expect(draft.notes.map((row) => [row.uid, row.section])).toEqual([
      [own.uid, "video"],
      ["audio-1", "audio"],
      ["chapters", "other"],
      ["qpfile", "other"],
    ]);
    expect(moveNoteToSection(base, "chapters", "video")).toBe(base);
  });

  it("keeps a section changed in the form when the engine answers with the old one", () => {
    const own = { ...newNote("French subtitles from Source 2.", "subtitles"), id: "custom-1", uid: "custom-1" };
    const saved = { ...base, notes: [...base.notes, own] };
    const moved = moveNoteToSection(saved, own.uid, "video");
    const next = mergeDraft(saved, moved, saved);
    expect(next.notes.find((row) => row.uid === own.uid)?.section).toBe("video");
    expect(toPayload(next).notes.find((row) => row.key === "custom-1")).toMatchObject({ section: "video" });
  });
});

describe("warnings", () => {
  it("are next to the row and say what Copy misses", () => {
    let draft = updateRow(base, "sources", "compare-1", { credit: "" });
    draft = insertRow(draft, "notes", newNote("French subtitles OCR-ed from Source 4."));
    const warnings = formWarnings(draft, base, []);
    expect(warnings.rows.get("compare-1")).toEqual([
      { message: "No credit.", missing: "credit for Source 2", fix: { label: "Thank GRP", patch: { credit: "GRP" } } },
    ]);
    expect(missingParts(warnings)).toEqual([
      "credit for Source 2",
      "link for Source vs Encode vs GRP",
      "Source 4, named in a note",
    ]);
  });

  it("drops an engine warning once its row changes", () => {
    const engine = [{ code: "comp_label_unknown", message: "GRP is not in the comparison list", section: "comps" as const, id: "comp-1", suggestion: "" }];
    expect(formWarnings(base, base, engine).rows.get("comp-1")?.[0].message).toBe("GRP is not in the comparison list.");
    const edited = updateRow(base, "comps", "comp-1", { title: "Source vs Encode 2" });
    expect(formWarnings(edited, base, engine).rows.has("comp-1")).toBe(false);
  });

  it("flags punctuation in a note before the save normalizes it", () => {
    expect(noteTextWarnings("AUDIO 1 was dithered .. from Source 2")).toEqual([
      "Check punctuation: repeated punctuation or a space before it.",
      "The note does not end with punctuation.",
    ]);
    expect(noteTextWarnings("Thai subtitles from Source 3...")).toEqual([]);
    expect(noteTextWarnings("Chapters included from source.")).toEqual([]);
  });

  it("shows the punctuation warning on its note row", () => {
    const row = newNote("english subtitles from Source 1..");
    const draft = insertRow(base, "notes", row, 1);
    const messages = formWarnings(draft, base, []).rows.get(row.uid)?.map((item) => item.message);
    expect(messages).toContain("Check punctuation: repeated punctuation or a space before it.");
  });
});

describe("subtitle notes", () => {
  const track = (name: string, codec = "subrip", enabled = true) => ({
    index: 0, file: "subs/x.srt", lang: "", name, default: false, forced: false, enabled, codec,
  });

  it("uses the film's languages and the source that has subtitles", () => {
    const draft = insertRow(base, "sources", newSource(base, { name: "Arc de Feu-mHDgz", provides: "Subtitles" }), 1);
    expect(subtitleNotes([track("English"), track("French")], draft)).toEqual([
      "English subtitles OCR-ed from Source 1.",
      "French subtitles OCR-ed from Source 2, retimed and added to the encode.",
      "French subtitles from Source 2, retimed to the encode.",
    ]);
  });

  it("skips tracks that are off and notes that are there", () => {
    const draft = insertRow(base, "notes", newNote("english subtitles OCR-ed from Source 1."));
    expect(subtitleNotes([track("English SDH"), track("Danish", "PGS", false), track("Chinese Simplified", "PGS")], draft)).toEqual([
      "Chinese subtitles left as PGS.",
    ]);
  });
});

describe("films that belong together", () => {
  const film = (id: string, source: string, descriptionTxt = "") =>
    ({ id, title: id, path: `E:\\w\\${id}`, sourcePath: source, descriptionTxt }) as Film;
  const ids = (group: ReturnType<typeof filmGroup>) => group?.films.map((item) => item.id);

  it("offers the episodes of one season, in order", () => {
    const files = [2, 1].map((n) => film(`ep${n}.mkv.1080p.x264-Clear`, `E:\\s\\Moscow\\ep${n}.mkv`));
    expect(filmGroup(files[0], files)).toMatchObject({ title: "Moscow", episodes: true });
    expect(ids(filmGroup(files[0], files))).toEqual([files[1].id, files[0].id]);
    const show = ["Show.S01E02.1080p", "Show.S01E01.1080p", "Show.S02E01.1080p"].map((name) => film(name, `F:\\${name}.mkv`));
    expect(ids(filmGroup(show[0], show))).toEqual(["Show.S01E01.1080p", "Show.S01E02.1080p"]);
    expect(filmGroup(show[2], show)).toBeNull();
  });

  it("keeps the parts of a film series apart", () => {
    const parts = [film("Rassvet", "F:\\Homecoming.Part.II.1970.mkv"), film("Duga", "F:\\Homecoming.Part.I.1970.mkv", "XXXXX")];
    expect(filmGroup(parts[0], parts)).toMatchObject({ title: "Homecoming", episodes: false });
    expect(parts.map((part) => descriptionStage(part.descriptionTxt))).toEqual(["none", "open"]);
  });
});

describe("updateNumbers", () => {
  it("changes only the numbers of a text edited by hand", () => {
    const current = result.text.replace("Chapters included", "My chapters, included");
    const generated = result.text.replace("21626 kbps", "19000 kbps").replace("encoded 100 frames", "encoded 200 frames");
    const next = updateNumbers(current, generated, [
      { what: "bitrate", episode: null, old: "21626 kbps", new: "19000 kbps" },
      { what: "log", episode: null, old: "", new: "" },
    ]);
    expect(next).toBe(generated.replace("Chapters included", "My chapters, included"));
    expect(updateNumbers("nothing", generated, [{ what: "bitrate", episode: null, old: "1 kbps", new: "2 kbps" }])).toBeNull();
  });

  it("replaces the encoder log and the dovi_tool summary together", () => {
    const code = (name: string, text: string) => `[spoiler][code]\n${name}\n${text}\n[/code][/spoiler]`;
    const current = `My notes\n${code("x265", "encoded 100 frames")}\n${code("dovi", "Frames: 100")}`;
    const generated = `Other notes\n${code("x265", "encoded 200 frames")}\n${code("dovi", "Frames: 200")}`;
    expect(updateNumbers(current, generated, [{ what: "log", episode: null, old: "", new: "" }])).toBe(
      `My notes\n${code("x265", "encoded 200 frames")}\n${code("dovi", "Frames: 200")}`,
    );
    expect(
      updateNumbers(current, code("x265", "encoded 200 frames"), [
        { what: "log", episode: null, old: "", new: "" },
      ]),
    ).toBeNull();
  });
});

describe("bbcode", () => {
  it("reads the template", () => {
    expect(parseBbcode("[center][b]Film[/b][/center]\n[size=12][*]one [b]x[/b]\n[*]two\n[/size]")).toEqual([
      { tag: "center", arg: "", children: [{ tag: "b", arg: "", children: ["Film"] }] },
      "\n",
      {
        tag: "size",
        arg: "12",
        children: [
          { tag: "item", arg: "", children: ["one ", { tag: "b", arg: "", children: ["x"] }] },
          { tag: "item", arg: "", children: ["two"] },
        ],
      },
    ]);
  });

  it("keeps code as typed, and unknown or unclosed tags as text", () => {
    expect(parseBbcode("[spoiler][code]\n[b]raw[/b]\n[/code][/spoiler][img]x[/img][b]open")).toEqual([
      { tag: "spoiler", arg: "", children: [{ tag: "code", arg: "", children: ["[b]raw[/b]"] }] },
      "[img]x[/img][b]open",
    ]);
  });

  it("drops the blank lines of a list", () => {
    expect(parseBbcode("[list]\n[*]a\n\n[/list]")).toEqual([
      { tag: "list", arg: "", children: [{ tag: "item", arg: "", children: ["a"] }] },
    ]);
  });
});
