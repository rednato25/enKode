import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
    { file: "subs/zh.srt", lang: "zh-Hans", name: "Chinese (Traditional)" },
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

function show(onSave = vi.fn(async (_pairs: string[]) => true), tools: object | undefined = { python: "py", filmPy: "film.py" }) {
  render(
    <SubsScreen film={FILM} busy={false} syncTools={tools as { python: string; filmPy: string } | undefined} onSave={onSave} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />,
  );
  return onSave;
}
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const commands = () => fake.queries.map((args) => args.filter((arg) => arg !== FILM.path).join(" "));

describe("Check sync", () => {
  it("shows only the files that need a look, and repairs the certain ones", async () => {
    const user = userEvent.setup();
    show();
    await user.click(button("Check sync"));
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
    await user.click(button("Check sync"));
    await user.click(await screen.findByRole("checkbox", { name: "German" }));
    await user.click(button("Copy for AI (1)"));
    await waitFor(() => expect(write).toHaveBeenCalledWith("the task"));
    expect(commands()[1]).toBe("subs-brief --json --dir 2");
    report = { ...report, tracks: [row(0, "English"), row(2, "French", { text: { changed: 3, before: ["a"], after: ["b"] } })] };
    await user.click(button("Check sync"));
    expect(await screen.findByText("Words changed in 3 lines")).toBeTruthy();
  });

  it("corrects a language code in the form, to be saved with the rest", async () => {
    const user = userEvent.setup();
    const onSave = show();
    await user.click(button("Check sync"));
    await user.click(await screen.findByRole("button", { name: "Correct it" }));
    expect(screen.queryByRole("button", { name: "Correct it" })).toBeNull();
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["subs.3.lang=zh-Hant"]);
  });

  it("says why a check failed, and is absent with an older engine", async () => {
    fake.answer = () => {
      throw new Error("the source could not be read");
    };
    const user = userEvent.setup();
    show();
    await user.click(button("Check sync"));
    expect((await screen.findByRole("alert")).textContent).toContain("could not be read");
  });

  it("is not offered by an older engine", () => {
    render(<SubsScreen film={FILM} busy={false} onSave={async () => true} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />);
    expect(screen.queryByRole("button", { name: "Check sync" })).toBeNull();
  });

  it("keeps a running check after the tab unmounts and stops it on request", async () => {
    const user = userEvent.setup();
    let finish!: (value: SyncReport) => void;
    fake.answer = (args) =>
      args[0] === "subs-check" ? new Promise<SyncReport>((resolve) => { finish = resolve; }) : undefined;
    const first = render(
      <SubsScreen film={FILM} busy={false} syncTools={{ python: "py", filmPy: "film.py" }} onSave={async () => true} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />,
    );
    await user.click(button("Check sync"));
    expect(button("Checking…").disabled).toBe(true);
    expect(within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent).toContain(
      "Listening to the film and comparing the files…",
    );
    expect(button("Stop").disabled).toBe(false);

    first.unmount();
    render(
      <SubsScreen film={FILM} busy={false} syncTools={{ python: "py", filmPy: "film.py" }} onSave={async () => true} onDiscover={none} onImportSource={none} onRemux={none} onRemoveSelected={none} />,
    );
    expect(button("Checking…").disabled).toBe(true);
    expect(within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent).toContain(
      "Listening to the film and comparing the files…",
    );

    await user.click(button("Stop"));
    await waitFor(() => expect(fake.queryCancels).toHaveLength(1));
    expect(fake.queryCancels[0]).toMatch(/^subs-check-/);
    expect(button("Check sync").disabled).toBe(false);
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
    await user.click(button("Check sync"));
    await screen.findByText("Made for 25 fps");
    fake.answer = (args) => (args[0] === "subs-check" ? new Promise<SyncReport>(() => {}) : undefined);
    await user.click(button("Check sync"));
    expect(button("Stop").disabled).toBe(false);
    await user.click(button("Stop"));
    await waitFor(() => expect(fake.queryCancels).toHaveLength(1));
    expect(within(screen.getByRole("region", { name: "Subtitle sync" })).getByRole("status").textContent).toBe(
      "Check stopped. The previous result is still shown.",
    );
    expect(screen.getByText("Made for 25 fps")).toBeTruthy();
    expect(button("Check sync").disabled).toBe(false);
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
