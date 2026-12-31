import { describe, expect, it } from "vitest";
import { parseChapterXml, serializeChapterXml } from "../chapters";

const XML = `<?xml version="1.0"?><Chapters><EditionEntry><EditionUID>1</EditionUID><ChapterAtom><ChapterUID>7</ChapterUID>
<ChapterTimeStart>00:00:00.000000000</ChapterTimeStart>
<ChapterDisplay><ChapterString>Opening</ChapterString><ChapterLanguage>eng</ChapterLanguage></ChapterDisplay>
<ChapterDisplay><ChapterString>Ouverture &amp; titre</ChapterString><ChapterLanguage>fre</ChapterLanguage></ChapterDisplay>
</ChapterAtom></EditionEntry></Chapters>`;

describe("chapters with names in two languages", () => {
  it("keep the second name when the first is edited", () => {
    const draft = parseChapterXml(XML);
    draft.rows[0].name = "Start";
    const again = parseChapterXml(serializeChapterXml(draft, { [draft.rows[0].key]: 0 }));
    expect(again.rows[0]).toMatchObject({ name: "Start", language: "eng", otherNames: [{ name: "Ouverture & titre", language: "fre" }] });
  });
});
