import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { Film } from "../../data/types";
import { DependenciesPanel } from "../../components/DependenciesPanel";
import { CompareSection } from "../../components/final/CompareSection";
import { fake } from "../../test/fakeBridge";
import { fakeTauri } from "../../test/fakeTauri";
import { testFilm } from "../../test/testFilm";
import { AudioScreen } from "../AudioScreen";
import { SubsScreen } from "../SubsScreen";
import { VideoScreen } from "../VideoScreen";

const none = () => {};
const save = () => vi.fn(async (_pairs: string[]) => true);
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

const TRACK = {
  track: 0, stream: 1, lang: "eng", title: "Main / DTS-HD MA", src: "DTS-HD MA", label: "5.1", channels: 6,
  default: true, action: "DD+ 5.1 1024", engine: "deew", fmt: "ddp", bitrate: 1024, mkv_name: "Original Mix",
};
const audioFilm = (track: object) => testFilm({ audio: [{ ...TRACK, ...track }] });

describe("AudioScreen", () => {
  const addAudio = () => vi.fn(async (_files: string[]) => true);
  const audio = (film: Film, onSave = save(), onAddAudio = addAudio()) => (
    <AudioScreen film={film} busy={false} onSave={onSave} onAddAudio={onAddAudio} onRunAudio={none} />
  );

  it("follows the film when `film audio` finishes with the tab open", () => {
    const view = render(audio(audioFilm({ done: false, file: "" })));
    view.rerender(audio(audioFilm({ done: true, file: "audio/01.ec3" })));
    expect(button("Save").disabled).toBe(true);
    expect(screen.getByText("Done")).toBeTruthy();
  });

  it("keeps the edit and sends nothing the user did not touch", async () => {
    const onSave = save();
    const user = userEvent.setup();
    const view = render(audio(audioFilm({ done: false, file: "" }), onSave));
    const name = screen.getByLabelText("Track name for track 1");
    await user.clear(name);
    await user.type(name, "5.1 Mix");
    view.rerender(audio(audioFilm({ done: true, file: "audio/01.ec3" }), onSave));
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.0.mkv_name=5.1 Mix"]);
  });

  it("changes the bitrate without opening the details", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(audio(audioFilm({}), onSave));
    const bitrate = screen.getByLabelText("Bitrate for track 1");
    await user.clear(bitrate);
    await user.type(bitrate, "768");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.0.bitrate=768"]);
  });

  it("proposes a bitrate when a copied track is switched to DD+", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(audio(audioFilm({ engine: "copy", fmt: "", bitrate: 0 }), onSave));
    expect(screen.queryByLabelText("Bitrate for track 1")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Output for track 1"), "DD+");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.0.engine=deew", "audio.0.fmt=ddp", "audio.0.bitrate=1024"]);
  });

  it("adds the audio of other versions or cuts through the file picker", async () => {
    const onAddAudio = addAudio();
    const user = userEvent.setup();
    fakeTauri.pickedFiles = ["F:\\other\\Shanghai.Blues.CHN.mkv", "F:\\other\\Shanghai.Blues.USA.mkv"];
    render(audio(audioFilm({}), save(), onAddAudio));
    await user.click(button("Add audio…"));
    await waitFor(() => expect(onAddAudio).toHaveBeenCalledWith(fakeTauri.pickedFiles));
    expect(button("Add audio…").disabled).toBe(false);
  });

  it("offers Add audio when the source has no audio tracks", async () => {
    const onAddAudio = addAudio();
    const user = userEvent.setup();
    fakeTauri.pickedFiles = ["E:\\demux\\audio\\_3-spa.dts"];
    const view = render(audio(testFilm({ audio: [] }), save(), onAddAudio));
    expect(screen.getByText("No audio tracks")).toBeTruthy();
    expect(screen.getByText("No audio tracks yet.")).toBeTruthy();
    expect(button("Run audio").disabled).toBe(true);
    expect(button("Add audio…").className).toContain("primary");
    await user.click(button("Add audio…"));
    await waitFor(() => expect(onAddAudio).toHaveBeenCalledWith(fakeTauri.pickedFiles));

    view.rerender(
      audio(
        audioFilm({
          done: false,
          file: "",
          added_from: { file: fakeTauri.pickedFiles[0], track: 0, name: "_3-spa", delay_ms: 0 },
        }),
        save(),
        onAddAudio,
      ),
    );
    expect(screen.getByText("Added from _3-spa")).toBeTruthy();
    expect(screen.queryByText("No audio tracks")).toBeNull();
    expect(button("Add audio…").className).not.toContain("primary");
  });

  it("shows when a track was added from another version", () => {
    render(
      audio(
        audioFilm({
          track: 3,
          mkv_name: "5.1 Mix",
          default: false,
          added_from: {
            file: "F:\\other\\Shanghai.Blues.1984.2160p.CHN.UHD.Blu-ray-DStudio.mkv",
            track: 0,
            name: "Shanghai.Blues.1984.2160p.CHN.UHD.Blu-ray-DStudio",
          },
        }),
      ),
    );
    expect(screen.getByText("Added from Shanghai.Blues.1984.2160p.CHN.UHD.Blu-ray-DStudio")).toBeTruthy();
  });

  it("shows the timestamp delay kept from the file an audio track was added from", () => {
    render(
      audio(
        audioFilm({
          track: 3,
          added_from: {
            file: "F:\\other\\Shanghai.Blues.CHN.mkv",
            track: 0,
            name: "Shanghai.Blues.CHN",
            delay_ms: 12314,
          },
        }),
      ),
    );
    expect(screen.getByText(/\+12\.314 s/)).toBeTruthy();
  });

  it("changes an added track's delay by 200 ms and saves it without converting again", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(
      audio(
        audioFilm({
          done: true,
          file: "audio/06.flac",
          added_from: {
            file: "F:\\other\\Shanghai.Blues.CHN.mkv",
            track: 1,
            name: "Shanghai.Blues.CHN",
            delay_ms: 12374,
          },
        }),
        onSave,
      ),
    );
    await user.click(screen.getByRole("button", { name: "Show details for track 1" }));
    const delay = screen.getByLabelText("Delay in milliseconds for track 1");
    expect((delay as HTMLInputElement).value).toBe("12374");
    await user.clear(delay);
    await user.type(delay, "12574");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.0.delay_ms=12574"]);
  });

  it("shows and saves the delay of a track that comes from the film source", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(
      audio(
        audioFilm({ engine: "copy", fmt: "", bitrate: 0, done: true, file: "audio/01.mka" }),
        onSave,
      ),
    );
    await user.click(screen.getByRole("button", { name: "Show details for track 1" }));
    const delay = screen.getByLabelText("Delay in milliseconds for track 1");
    expect((delay as HTMLInputElement).value).toBe("0");
    await user.clear(delay);
    await user.type(delay, "200");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.0.delay_ms=200"]);
  });

  it("removes an added track from the list without touching a track from the source", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(
      audio(
        audioFilm({
          done: true,
          file: "audio/06.flac",
          added_from: {
            file: "F:\\other\\Shanghai.Blues.CHN.mkv",
            track: 1,
            name: "Shanghai.Blues.CHN",
            delay_ms: 12374,
          },
        }),
        onSave,
      ),
    );
    await user.click(button("Remove"));
    const ask = screen.getByRole("dialog", { name: "Remove this audio track?" });
    expect(ask.textContent).toContain("audio/06.flac is deleted");
    expect(onSave).not.toHaveBeenCalled();
    await user.click(within(ask).getByRole("button", { name: "Remove and delete" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(["audio.0.remove=true"]));
  });

  it("removes an added track at once when no converted file is lost", async () => {
    const onSave = save();
    const user = userEvent.setup();
    const added_from = { file: "F:\\other\\Shanghai.Blues.CHN.mkv", track: 1, name: "Shanghai.Blues.CHN" };
    render(audio(audioFilm({ done: false, file: "", added_from }), onSave));
    await user.click(button("Remove"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(["audio.0.remove=true"]));
  });

  it("has no error on a bitrate field that FLAC hides", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(audio(audioFilm({ channels: 2, label: "2.0" }), onSave));
    await user.clear(screen.getByLabelText("Bitrate for track 1"));
    expect(screen.getByRole("alert").textContent).toContain("Enter the bitrate");
    await user.selectOptions(screen.getByLabelText("Output for track 1"), "FLAC");
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.0.engine=flac", "audio.0.fmt=flac"]);
  });

  it("does not offer to remove a track that comes from the film source", () => {
    render(audio(audioFilm({})));
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });

  it("does not offer Add audio over unsaved edits", async () => {
    const user = userEvent.setup();
    render(audio(audioFilm({})));
    await user.type(screen.getByLabelText("Track name for track 1"), " changed");
    expect(button("Add audio…").disabled).toBe(true);
    expect(button("Add audio…").title).toContain("Save or discard");
  });

  it("reorders audio tracks with the arrow buttons and saves audio.order, then follows the new film order", async () => {
    const onSave = save();
    const user = userEvent.setup();
    const tracks = [0, 1, 2].map((slot) => ({
      ...TRACK, track: slot, index: slot, stream: slot, title: `Source ${slot}`, mkv_name: `Mix ${slot}`,
    }));
    const view = render(audio(testFilm({ audio: tracks }), onSave));
    const titles = () => [...view.container.querySelectorAll("tr.audiotrackrow .audiotracktitle")].map((node) => node.textContent);
    expect(titles()).toEqual(["Source 0", "Source 1", "Source 2"]);
    expect(button("Move track 1 up").disabled).toBe(true);
    expect(button("Move track 3 down").disabled).toBe(true);
    await user.click(button("Move track 3 up"));
    expect(titles()).toEqual(["Source 0", "Source 2", "Source 1"]);
    expect(button("Move track 2 up").disabled).toBe(false);
    expect(button("Move track 3 down").disabled).toBe(true);
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["audio.order=0,2,1"]);

    const saved = [tracks[0], tracks[2], tracks[1]].map((track, index) => ({ ...track, index }));
    view.rerender(audio(testFilm({ audio: saved }), onSave));
    expect(titles()).toEqual(["Source 0", "Source 2", "Source 1"]);
    expect(button("Save").disabled).toBe(true);
  });

  it("drops an audio order change when the order is moved back before saving", async () => {
    const onSave = save();
    const user = userEvent.setup();
    const tracks = [0, 1, 2].map((slot) => ({
      ...TRACK, track: slot, index: slot, stream: slot, title: `Source ${slot}`, mkv_name: `Mix ${slot}`,
    }));
    render(audio(testFilm({ audio: tracks }), onSave));
    await user.click(button("Move track 3 up"));
    expect(button("Save").disabled).toBe(false);
    await user.click(button("Move track 3 up"));
    expect(button("Save").disabled).toBe(true);
    expect(onSave).not.toHaveBeenCalled();
  });
});

describe("VideoScreen", () => {
  const video = (film: Film, onSave = save()) => (
    <VideoScreen
      film={film}
      busy={false}
      onSave={onSave}
      onRunEdges={none}
      onClearEdges={none}
      onViewEdges={none}
      onViewSource={none}
      onPreviewCrop={none}
      onAnalyzeDeinterlace={none}
      onAnalyzeDeinterlaceThorough={none}
      onApplyDeinterlace={none}
    />
  );
  const tune = { "aq-mode": 5, "aq-strength": 0.85, "psy-rd": 1.5, "psy-rdoq": 1.2, ipratio: 1.3, pbratio: 1.2, bframes: 12, ref: 5 };
  const hdr = (values: object) => ({
    codec: "x265",
    video: { tune, hdr: true, dv: true, bake: true, max_cll: "680,31", max_cll_from: "rpu_10s", cll_mode: "full", ...values },
    info: { width: 3840, height: 2160, dv_profile: 7, dv_el: "FEL" },
  });
  const state = { state: { codec: "x265", hdr: true, dv: true, bake: true } };

  it("opens clean when the saved size is within 2 px of the automatic one", () => {
    render(video(testFilm({}, { state: { height: 1038 } })));
    expect(screen.getByLabelText<HTMLInputElement>("Height").value).toBe("1038");
    expect(button("Save").disabled).toBe(true);
    expect(button("Discard").disabled).toBe(true);
  });

  it("keeps a 1080p source at its size with x265 after a crop change", async () => {
    const user = userEvent.setup();
    render(video(testFilm({ codec: "x265" }, { state: { codec: "x265" } })));
    const top = screen.getByLabelText("Top");
    await user.clear(top);
    await user.type(top, "22");
    expect(screen.getByLabelText<HTMLInputElement>("Width").value).toBe("1920");
    expect(screen.getByLabelText<HTMLInputElement>("Height").value).toBe("1038");
  });

  it("shows the saved field analysis and lets the recommendation be applied", async () => {
    const onAnalyze = vi.fn();
    const onAnalyzeThorough = vi.fn();
    const onApply = vi.fn();
    const film = testFilm({
      video: { filters: { deinterlace: null } },
      interlace_scan: {
        at: "2026-12-28T10:00:00.000Z",
        text: "interlaced video: QTGMC, top field first (13 telecine, 23 video, 1 progressive). The film is mixed",
        sure: false,
        recommended: { method: "qtgmc", tff: true },
        scenes: 40,
      },
    });
    render(
      <VideoScreen
        film={film}
        busy={false}
        onSave={save()}
        onRunEdges={none}
        onClearEdges={none}
        onViewEdges={none}
        onViewSource={none}
        onPreviewCrop={none}
        onAnalyzeDeinterlace={onAnalyze}
        onAnalyzeDeinterlaceThorough={onAnalyzeThorough}
        onApplyDeinterlace={onApply}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("Mixed film");
    expect(screen.getByRole("status").textContent).toContain("13 telecine");
    expect(screen.getByRole("status").textContent).toContain("40 scenes");
    expect(document.querySelector(".deinterlacechange")?.textContent).toContain("from None to QTGMC · TFF · Slower · FPSDivisor 2");
    await userEvent.setup().click(button("Apply QTGMC"));
    expect(onApply).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(button("Analyze again"));
    expect(onAnalyze).toHaveBeenCalledTimes(1);
    await userEvent.setup().click(button("More deinterlace actions"));
    await userEvent.setup().click(screen.getByRole("menuitem", { name: "Analyze thoroughly (120 scenes)" }));
    expect(onAnalyzeThorough).toHaveBeenCalledTimes(1);
  });

  it("takes the measured max CLL while another field is edited", async () => {
    const onSave = save();
    const user = userEvent.setup();
    const view = render(video(testFilm(hdr({}), state), onSave));
    await user.selectOptions(screen.getByLabelText("Preset"), "slower");
    view.rerender(video(testFilm(hdr({ max_cll: "770,204", max_cll_from: "measured" }), state), onSave));
    expect(screen.getByLabelText<HTMLInputElement>(/Max CLL/).value).toBe("770,204");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["preset=slower"]);
  });

  it("suggests raising B-frames from the last encode without changing the setting", () => {
    const tail = `x264 [INFO]: consecutive B-frames: ${Array.from({ length: 12 }, () => "0.0%").join(" ")} 9.0%`;
    const film = testFilm({}, { bundle: { x264LogTail: tail } });
    const view = render(video(film));
    expect(screen.getByText("B-frames 12: 9.0% reached the limit — try 14–16")).toBeTruthy();
    const input = document.getElementById("video-tune-bframes") as HTMLInputElement;
    expect(input.value).toBe("12");
    expect(button("Save").disabled).toBe(true);
    view.rerender(video(testFilm({}, {})));
    expect(screen.queryByText(/reached the limit/)).toBeNull();
  });

  it("explains the HDR source and refuses what the engine refuses", () => {
    const view = render(video(testFilm(hdr({}), state)));
    expect(screen.getByText("Dolby Vision P7 FEL + HDR10")).toBeTruthy();
    expect(screen.getByText(/first 10 seconds/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>(/Bake the FEL layer/).checked).toBe(true);
    const profile5 = { ...hdr({ bake: false }), info: { dv_profile: 5, dv_el: null } };
    view.rerender(video(testFilm(profile5, state)));
    expect(screen.getAllByRole("alert")[0].textContent).toContain("profile 5 cannot be encoded");
  });
});

describe("Final comparisons", () => {
  it.each([["qtgmc", "QTGMC proof"], ["tivtc", "TIVTC proof"]])("offers the proof of the deinterlacer in use: %s", async (method, name) => {
    const onPreview = vi.fn();
    const film = testFilm({
      video: { filters: { deinterlace: { method, tff: true } } },
    });
    film.hasFinal = true;
    render(
      <CompareSection
        film={film}
        busy={false}
        compareRunning={false}
        onRun={none}
        onPreviewDeinterlace={onPreview}
      />,
    );
    await userEvent.setup().click(button(name));
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it("never reads the enhancement layer because of a tick, and writes the script at once when it is there", async () => {
    const user = userEvent.setup();
    const onUpdate = vi.fn(async () => ({ ok: true }));
    const onRun = vi.fn();
    const film = { ...testFilm(), hasFinal: true, isP7Fel: true, compare: { baked: false, extra: [], labels: true } };
    const section = (layerReady: boolean) => (
      <CompareSection film={{ ...film, layerReady }} busy={false} compareRunning={false} onRun={onRun} onUpdateCompare={onUpdate} />
    );
    const view = render(section(false));
    await user.click(screen.getByRole("checkbox", { name: /enhancement layer/ }));
    expect(await screen.findByText(/reads it from the source once/)).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(onUpdate).not.toHaveBeenCalled();
    await user.click(button("Compare in VSView"));
    expect(onRun).toHaveBeenCalledWith("compare", { extras: [], baked: true });
    view.rerender(section(true));
    await user.click(screen.getByRole("checkbox", { name: /enhancement layer/ }));
    await waitFor(() => expect(onUpdate).toHaveBeenCalledWith([], false));
  });
});

describe("DependenciesPanel", () => {
  it("shows what the shell said, which arrives as a plain string", async () => {
    fake.probeError = "Access is denied. (os error 5)";
    const paths = {
      workDir: "E:\\work", toolsDir: "E:\\tools", filmPy: "E:\\tools\\film.py", python: "python.exe",
      vsview: "vsview.exe", notifications: false, tmdbApiKey: "", tvdbApiKey: "",
    };
    render(<DependenciesPanel settings={paths} overrides={{}} platform="windows" onOverrideChange={none} />);
    expect(await screen.findByText("Access is denied. (os error 5)")).toBeTruthy();
  });
});

describe("SubsScreen", () => {
  const SUBS = [
    { file: "subs/fr.srt", lang: "fre", name: "French" },
    { file: "subs/de.srt", lang: "ger", name: "German" },
    { file: "subs/en.srt", lang: "eng", name: "English" },
  ];
  const subs = (film: Film, onSave = save()) => (
    <SubsScreen
      film={film}
      busy={false}
      onSave={onSave}
      onDiscover={none}
      onImportSource={none}
      onRemux={none}
      onRemoveSelected={none}
    />
  );

  it("edits names, languages and Include from the keyboard", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(subs(testFilm({ subs: SUBS }), onSave));
    await user.click(screen.getByLabelText("Track 1 name"));
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByLabelText("Track 2 name"));
    await user.keyboard("Deutsch{Control>} {/Control}");
    await user.click(screen.getByLabelText("Track 1 language"));
    await user.keyboard("{Control>}a{/Control}spa");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith([
      "subs.0.lang=spa",
      "subs.0.name=Spanish",
      "subs.1.name=Deutsch",
      "subs.1.enabled=false",
    ]);
  });

  it("moves selected rows, and sets Include for a range", async () => {
    const onSave = save();
    const user = userEvent.setup();
    render(subs(testFilm({ subs: SUBS }), onSave));
    await user.click(screen.getByLabelText("Track 1 include in mux"));
    await user.keyboard("{Shift>}");
    await user.click(screen.getByLabelText("Track 2 include in mux"));
    await user.keyboard("{/Shift}");
    await user.click(screen.getByLabelText("Select track 3"));
    await user.keyboard("{Alt>}{ArrowUp}{ArrowUp}{/Alt}");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["subs.0.enabled=false", "subs.1.enabled=false", "subs.order=2,0,1"]);
  });

  it("searches the origin by code and takes the release of the file", async () => {
    const onSave = save();
    const user = userEvent.setup();
    const files = [
      { file: "subs/Film.1969.1080p.BluRay.x264-FAN.ro.srt", lang: "rum", name: "Romanian" },
      { file: "subs/a.srt", lang: "dan", name: "Danish" },
      { src_id: 3, lang: "eng", name: "English" },
    ];
    render(subs(testFilm({ subs: files, source: "F:\\Film.1969.REMUX-LM.mkv" }), onSave));
    expect(screen.getByLabelText<HTMLInputElement>("Track 3 origin").placeholder).toBe("Film.1969.REMUX-LM");
    await user.click(screen.getByLabelText("Track 1 origin"));
    await user.click(screen.getByRole("option", { name: /x264-FAN/ }));
    expect(screen.queryByText("Clear selection")).toBeNull();
    await user.click(screen.getByLabelText("Track 2 origin"));
    await user.keyboard("nf{Enter}");
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["subs.0.origin=Film.1969.1080p.BluRay.x264-FAN", "subs.1.origin=Netflix"]);
  });

  it("reads the origin from the file name until one is typed", async () => {
    const onSave = save();
    const user = userEvent.setup();
    const files = [
      { file: "subs/Film.1969.iT.WEB.da.srt", lang: "dan", name: "Danish" },
      { file: "subs/Film.ro.srt", lang: "rum", name: "Romanian" },
      { file: "subs/Film.1969.NF.WEB.sv.srt", lang: "swe", name: "Swedish", origin: "subs.ro" },
    ];
    render(subs(testFilm({ subs: files }), onSave));
    const origin = (track: number) => screen.getByLabelText<HTMLInputElement>(`Track ${track} origin`);
    expect([origin(1).value, origin(1).placeholder]).toEqual(["", "iTunes"]);
    expect(origin(3).value).toBe("subs.ro");
    expect(screen.getByText("3 of 3 included in the mux. 1 retail.")).toBeTruthy();
    await user.type(origin(2), "subs.ro");
    await user.clear(origin(3));
    expect(screen.getByText("3 of 3 included in the mux. 2 retail.")).toBeTruthy();
    await user.click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(["subs.1.origin=subs.ro", "subs.2.origin="]);
  });
});
