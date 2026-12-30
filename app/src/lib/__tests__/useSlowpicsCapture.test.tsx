import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Film } from "../../data/types";
import type { BridgeSettings } from "../settings";

const bridge = vi.hoisted(() => ({
  scanVsviewUploads: vi.fn(),
  addProofLink: vi.fn(async () => {}),
  addSlowpicsLink: vi.fn(async () => {}),
}));
vi.mock("../bridge", () => bridge);
vi.mock("../trackerSync", () => ({ changeTracker: vi.fn(async () => {}) }));

import { useSlowpicsCapture } from "../useSlowpicsCapture";

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function capture(uploads: { url: string; proof: string | null }[]) {
  const film = { id: "a", title: "Film", path: "D:\\w\\Film", slowPicsLinks: [] } as unknown as Film;
  bridge.scanVsviewUploads.mockResolvedValue(uploads.map((upload) => ({ ...upload, filmDirs: ["D:\\w\\Film"] })));
  const options = {
    enabled: true,
    films: [film],
    paths: { filmPy: "film.py", python: "python", workDir: "D:\\w" } as BridgeSettings,
    editorDirty: false,
    refreshWorkspace: async () => {},
    pushToast: () => {},
  };
  renderHook(() => useSlowpicsCapture(options));
}

it.each(["deinterlace", "reupscaled"])("saves an upload of the %s proof as that proof", async (proof) => {
  capture([{ url: "https://slow.pics/c/Proof1", proof }]);
  await waitFor(() =>
    expect(bridge.addProofLink).toHaveBeenCalledWith("python", "film.py", "D:\\w\\Film", "https://slow.pics/c/Proof1", proof),
  );
  expect(bridge.addSlowpicsLink).not.toHaveBeenCalled();
});

it("saves any other upload as a comparison", async () => {
  capture([{ url: "https://slow.pics/c/Comp1", proof: null }]);
  await waitFor(() =>
    expect(bridge.addSlowpicsLink).toHaveBeenCalledWith("python", "film.py", "D:\\w\\Film", "https://slow.pics/c/Comp1"),
  );
  expect(bridge.addProofLink).not.toHaveBeenCalled();
});
