import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Film } from "../../data/types";
import type { SyncReport, SyncTrack } from "../../lib/subtitleSync";
import { resetSubtitleSync } from "../../lib/subtitleSyncSession";
import { fake } from "../../test/fakeBridge";
import { testFilm } from "../../test/testFilm";
import { AudioScreen } from "../AudioScreen";
import { SubsScreen } from "../SubsScreen";

const none = () => {};
const row = (index: number, name: string, patch: Partial<SyncTrack> = {}): SyncTrack => ({
  index, name, file: `subs/${name}.srt`, state: "ok", summary: "In time", cues: 900, windows: [], confirmed: true, issues: [], text: null, fixable: false, ...patch,
});
const FILM = testFilm({
  subs: [
    { file: "subs/English.srt", lang: "eng", name: "English" },
    { file: "subs/German.srt", lang: "ger", name: "German" },
    { file: "subs/French.srt", lang: "fre", name: "French" },
    { file: "subs/Chinese (Traditional).srt", lang: "zh-Hans", name: "Chinese (Traditional)" },
  ],
});
let report: SyncReport;

beforeEach(() => {
  resetSubtitleSync();
  report = {
    sound: "01.flac",
    reference: { name: "English", file: "subs/English.srt", disc: false },
    tracks: [
      row(0, "English"),
      row(1, "German", { state: "fps", summary: "Made for 25 fps", fixable: true }),
      row(2, "French", { state: "cut", summary: "Another cut: in time until about 1:10:00, 0.9 s late to the end" }),
      row(3, "Chinese (Traditional)"),
    ],
    codes: [{ index: 3, lang: "zh-Hans", better: "zh-Hant" }],
  };
  fake.answer = (args) => (args[0] === "subs-check" ? report : args[0] === "subs-brief" ? { text: "the task" } : args[0] === "subs-fix" ? [{ index: 1, ok: true, text: "Repaired: frame rate" }] : undefined);
});

const subs = (film: Film, onSave = async (_pairs: string[]) => true) => (
  <SubsScreen film={film} busy={false} syncTools={{ python: "py", filmPy: "film.py" }} onSave={onSave} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />
);

function show(onSave = vi.fn(async (_pairs: string[]) => true), tools: object | undefined = { python: "py", filmPy: "film.py" }) {
  render(
    <SubsScreen film={FILM} busy={false} syncTools={tools as { python: string; filmPy: string } | undefined} onSave={onSave} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />,
  );
  return onSave;
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
/** One menu holds what adds tracks and what checks them. */
const checkSync = async (user: UserEvent) => {
  await user.click(button("Add / check"));
  await user.click(screen.getByRole("menuitem", { name: "Check sync" }));
};
const commands = () => fake.queries.map((args) => args.filter((arg) => arg !== FILM.path).join(" "));

describe("Check sync", () => {
  it("shows only the files that need a look, and repairs the certain ones", async () => {
    const user = userEvent.setup();
    show();
    await checkSync(user);
    const panel = await screen.findByRole("region", { name: "Subtitle sync" });
    await within(panel).findByText("Made for 25 fps");
    expect(panel.textContent).toContain("2 files in time. Measured against English and the sound of the film.");
    expect(within(panel).queryByRole("checkbox", { name: "English" })).toBeNull();
    report = { ...report, tracks: report.tracks.map((track) => (track.index === 1 ? row(1, "German") : track)) };
    await user.click(button("Repair 1 file"));
    await within(panel).findByText("German: Repaired: frame rate");
    expect(commands()).toEqual(["subs-check --json --dir", "subs-fix --json --dir 1", "subs-check --json --dir"]);
    expect(within(panel).queryByText("Made for 25 fps")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Repair/ })).toBeNull();
  });

  it("copies the task for the AI for the chosen files, and says when words changed", async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    show();
    await checkSync(user);
    await user.click(await screen.findByRole("checkbox", { name: "German" }));
    await user.click(button("Copy for AI (1)"));
    await waitFor(() => expect(write).toHaveBeenCalledWith("the task"));
    expect(commands()[1]).toBe("subs-brief --json --dir 2");
    report = { ...report, tracks: [row(0, "English"), row(2, "French", { text: { changed: 3, before: ["a"], after: ["b"] } })] };
    await checkSync(user);
    expect(await screen.findByText("Words changed in 3 lines")).toBeTruthy();
  });

  it("corrects a language code in the form, to be saved with the rest", async () => {
    const user = userEvent.setup();
    const onSave = show();
    await checkSync(user);
    await user.click(await screen.findByRole("button", { name: "Correct it" }));
    expect(screen.queryByRole("button", { name: "Correct it" })).toBeNull();
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["subs.3.lang=zh-Hant"]);
  });

  it("acts on the file, not on the row it had during the check", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (_pairs: string[]) => true);
    const view = render(subs(FILM, onSave));
    await checkSync(user);
    await screen.findByText("Made for 25 fps");
    // English was removed, a new file came first, and the paths are written the Windows way.
    const changed = testFilm({
      subs: [
        { file: "subs\\Danish.srt", lang: "dan", name: "Danish" },
        { file: "subs\\Chinese (Traditional).srt", lang: "zh-Hans", name: "Chinese (Traditional)" },
        { file: "subs\\French.srt", lang: "fre", name: "French" },
        { file: "subs\\German.srt", lang: "ger", name: "German" },
      ],
    });
    view.rerender(subs(changed, onSave));
    await user.click(button("Copy for AI (2)"));
    await waitFor(() => expect(commands()[1]).toBe("subs-brief --json --dir 3 2"));
    await user.click(button("Correct it"));
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["subs.1.lang=zh-Hant"]);
  });

  it("repairs the row the file has now, and forgets a file that is gone", async () => {
    const user = userEvent.setup();
    const view = render(subs(FILM));
    await checkSync(user);
    await screen.findByText("Made for 25 fps");
    view.rerender(subs(testFilm({ subs: [{ file: "subs/German.srt", lang: "ger", name: "German" }] })));
    expect(screen.queryByRole("checkbox", { name: "French" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Correct it" })).toBeNull();
    await user.click(button("Repair 1 file"));
    await waitFor(() => expect(commands()).toContain("subs-fix --json --dir 0"));
    view.rerender(subs(testFilm({ subs: [{ file: "subs/Danish.srt", lang: "dan", name: "Danish" }] })));
    expect(screen.queryByRole("button", { name: /^Repair/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Copy for AI/ })).toBeNull();
  });

  it("says why a check failed, and is absent with an older engine", async () => {
    fake.answer = () => {
      throw new Error("the source could not be read");
    };
    const user = userEvent.setup();
    show();
    await checkSync(user);
    expect((await screen.findByRole("alert")).textContent).toContain("could not be read");
  });

  it("is not offered by an older engine", async () => {
    render(<SubsScreen film={FILM} busy={false} onSave={async () => true} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />);
    await userEvent.setup().click(button("Add / check"));
    expect(screen.getByRole("menuitem", { name: "Import from source" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Check sync" })).toBeNull();
  });

  it("keeps a running check after the tab unmounts and stops it on request", async () => {
    const user = userEvent.setup();
    let finish!: (value: SyncReport) => void;
    fake.answer = (args) =>
      args[0] === "subs-check" ? new Promise<SyncReport>((resolve) => { finish = resolve; }) : undefined;
    const first = render(
      <SubsScreen film={FILM} busy={false} syncTools={{ python: "py", filmPy: "film.py" }} onSave={async () => true} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />,
    );
    await checkSync(user);
    expect(within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent).toContain(
      "Listening to the film and comparing the files…",
    );
    expect(button("Stop").disabled).toBe(false);

    first.unmount();
    render(
      <SubsScreen film={FILM} busy={false} syncTools={{ python: "py", filmPy: "film.py" }} onSave={async () => true} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />,
    );
    expect(within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent).toContain(
      "Listening to the film and comparing the files…",
    );

    await user.click(button("Stop"));
    await waitFor(() => expect(fake.queryCancels).toHaveLength(1));
    expect(fake.queryCancels[0]).toMatch(/^subs-check-/);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    const stopped = screen.getByRole("region", { name: "Subtitle sync" });
    expect(within(stopped).getByRole("status").textContent).toBe("Check stopped. Nothing was changed.");

    await act(async () => {
      finish(report);
      await Promise.resolve();
    });
    expect(screen.queryByText("Made for 25 fps")).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent,
    ).toBe("Check stopped. Nothing was changed.");
  });

  it("keeps the previous report when a new check is stopped", async () => {
    const user = userEvent.setup();
    render(
      <SubsScreen film={FILM} busy={false} syncTools={{ python: "py", filmPy: "film.py" }} onSave={async () => true} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />,
    );
    await checkSync(user);
    await screen.findByText("Made for 25 fps");
    fake.answer = (args) => (args[0] === "subs-check" ? new Promise<SyncReport>(() => {}) : undefined);
    await checkSync(user);
    expect(button("Stop").disabled).toBe(false);
    await user.click(button("Stop"));
    await waitFor(() => expect(fake.queryCancels).toHaveLength(1));
    expect(within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent).toBe(
      "Check stopped. The previous result is still shown.",
    );
    expect(screen.getByText("Made for 25 fps")).toBeTruthy();
  });
});

describe("channel layout", () => {
  it("can be chosen for a dee_shim track", async () => {
    const onSave = vi.fn(async (_pairs: string[]) => true);
    const user = userEvent.setup();
    const film = testFilm({ audio: [{ track: 0, stream: 1, lang: "eng", src: "LPCM", label: "4.0", channels: 4, default: true, engine: "shim", fmt: "ddp", bitrate: 1024, mkv_name: "Original Mix" }] });
    render(<AudioScreen film={film} busy={false} onSave={onSave} onAddAudio={async () => true} onRunAudio={none} />);
    await user.click(button("Show details for track 1"));
    const layout = screen.getByLabelText<HTMLSelectElement>("Channel layout");
    expect([...layout.options].map((option) => option.value)).toEqual(["", "3.1", "4.0", "4.0-quad"]);
    await user.selectOptions(layout, "4.0-quad");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.0.layout=4.0-quad"]);
  });
});
