import { describe, expect, it } from "vitest";
import type { AudioTrackData } from "../../data/types";
import { audioForm, rebaseAudioForm } from "../audioForm";

const track = (index: number, slot: number, overrides: Partial<AudioTrackData> = {}): AudioTrackData => ({
  index, track: slot, stream: slot, src: "FLAC", label: "2.0", title: `Source ${slot}`, lang: "chi",
  channels: 2, bits: 16, commentary: false, default: slot === 0, action: "FLAC 16-bit",
  engine: "flac", fmt: "flac", bitrate: 0, downmix: "", layout: "", suffix: "FLAC2.0",
  mkvName: `Mix ${slot}`, desc: "", file: `audio/0${slot + 1}.flac`, done: true, delayMs: 0, ...overrides,
});
const at = (tracks: AudioTrackData[]) => tracks.map((item, index) => ({ ...item, index }));
const make = (tracks: AudioTrackData[]) => tracks.map((item, index) => track(index, item.track, item));

describe("audioForm order", () => {
  it("starts in film.json order and keeps edits with the track when that order changes", () => {
    const tracks = make([track(0, 5), track(1, 1), track(2, 3)]);
    const form = audioForm(tracks);
    form.drafts[1] = { ...form.drafts[1], mkvName: "Renamed" };
    form.drafts[2] = { ...form.drafts[2], delayMs: "250" };
    const next = at([tracks[1], tracks[2], tracks[0]]);
    next[0].mkvName = "Renamed";
    next[1].delayMs = 250;
    const moved = rebaseAudioForm(form, tracks, next);
    expect(moved.drafts[0].mkvName).toBe("Renamed");
    expect(moved.drafts[1].delayMs).toBe("250");
    expect(moved.order).toEqual([0, 1, 2]);
  });

  it("keeps the chosen order while the film's other fields change", () => {
    const tracks = make([track(0, 5), track(1, 1), track(2, 3)]);
    const form = audioForm(tracks);
    form.order = [2, 0, 1];
    const next = at([tracks[1], tracks[2], tracks[0]]);
    next[0].mkvName = "Changed";
    const moved = rebaseAudioForm(form, tracks, next);
    expect(moved.order.map((index) => next[index].track)).toEqual([3, 5, 1]);
    expect(moved.drafts[0].mkvName).toBe("Changed");
  });

  it("starts from the film's order when a track is added or removed", () => {
    const tracks = make([track(0, 0), track(1, 1), track(2, 2)]);
    const form = audioForm(tracks);
    form.order = [2, 0, 1];
    const next = at([tracks[0], tracks[2]]);
    const moved = rebaseAudioForm(form, tracks, next);
    expect(moved.order).toEqual([0, 1]);
    expect(moved.drafts.map((draft) => draft.mkvName)).toEqual(["Mix 0", "Mix 2"]);
  });
});
