import { describe, expect, it } from "vitest";
import { episodeLabel, episodeLabels, filmLabel, groupBySeries } from "../series";

const film = (id: string, sourcePath: string, title = id) => ({ id, title, sourcePath });
const summary = (films: ReturnType<typeof film>[]) =>
  groupBySeries(films).map((group) => [group.title, group.films.map((item) => item.id)]);

describe("groupBySeries", () => {
  it("groups SxxEyy releases of one show, with or without the year", () => {
    expect(
      summary([
        film("Show.2020.S01E10.1080p.x264-Clear", "F:\\a\\x10.mkv"),
        film("Other.Film.1999.1080p.x264-Clear", "F:\\a\\Other.Film.1999.mkv"),
        film("Show.S01E02.1080p.x264-Clear", "F:\\b\\x2.mkv"),
      ]),
    ).toEqual([
      ["Show", ["Show.S01E02.1080p.x264-Clear", "Show.2020.S01E10.1080p.x264-Clear"]],
      ["", ["Other.Film.1999.1080p.x264-Clear"]],
    ]);
  });

  it("groups the parts named in the source files, in part order", () => {
    const part = (id: string, number: string) =>
      film(id, `F:\\Downloads\\Homecoming.Part.${number}.Name.1971.AKA.Vozvrashchenie.mkv`);
    expect(summary([part("berlin", "IV"), part("shturm", "V"), part("duga", "I")])).toEqual([
      ["Homecoming", ["duga", "berlin", "shturm"]],
    ]);
  });

  it("leaves out the words every part starts with", () => {
    const part = (title: string) => film(title, `F:\\t\\Homecoming.Part.${title.length}.mkv`, title);
    const films = [part("Vozvrashchenie Rassvet"), part("Vozvrashchenie Staryy most")];
    expect(episodeLabels(films)).toEqual(["Rassvet", "Staryy most"]);
    expect(episodeLabel(films[0])).toBe("Vozvrashchenie Rassvet");
    expect(episodeLabels([part("Same"), part("Same")])).toEqual(["Same", "Same"]);
  });

  it("groups numbered files of one folder under the folder name", () => {
    const films = [
      film("ep2.mkv.1080p", "E:\\mine\\Road to Harbin\\ep2.mkv"),
      film("ep1.mkv.1080p", "E:\\mine\\Road to Harbin\\ep1.mkv"),
    ];
    expect(summary(films)).toEqual([["Road to Harbin", ["ep1.mkv.1080p", "ep2.mkv.1080p"]]]);
    expect(episodeLabel(films[0])).toBe("ep2");
    expect(filmLabel(films[0])).toBe("Road to Harbin ep2");
    expect(filmLabel(film("x", "F:\\a\\x.mkv", "Ice"))).toBe("Ice");
  });

  it("keeps unrelated films of one folder apart", () => {
    expect(
      summary([film("Ice", "F:\\t\\Frost.1970.mkv"), film("Kes", "F:\\t\\Wren.1969.mkv"), film("None", "")]),
    ).toEqual([
      ["", ["Ice"]],
      ["", ["Kes"]],
      ["", ["None"]],
    ]);
  });
});
