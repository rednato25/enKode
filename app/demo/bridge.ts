import type * as Bridge from "../src/lib/bridge";
import { fakeBridgeModule } from "../src/test/fakeBridge";

const AUDIO_DEFAULTS = {
  schema: 1,
  path: "E:\\tools\\audio_defaults.json",
  source: "defaults",
  tiers: {
    compact: { main_7_1: 1280, main_3_0_6_1: 768, main_1_0_2_0: 256 },
    transparent: { main_7_1: 1536, main_3_0_6_1: 1024, main_1_0_2_0: 384 },
  },
  main_stereo_engine: "flac",
  main_surround_engine: "dee",
  object_audio: "atmos",
  commentary_aac: 128,
};

/** What the test bridge does not answer. */
const extra: Partial<typeof Bridge> = {
  readAudioDefaults: async () => ({ code: 0, stdout: JSON.stringify(AUDIO_DEFAULTS), stderr: "" }),
  probeTools: async (probes) =>
    probes.map(({ id, path }) => ({
      id,
      path,
      exists: true,
      isFile: /\.\w+$/.test(path),
      isDir: !/\.\w+$/.test(path),
      code: 0,
      stdout: id.includes("x265") ? "x265 [info]: HEVC encoder version 4.3+22" : "",
      stderr: "",
    })),
  checkAppUpdate: async () => ({
    currentVersion: "0.9.6",
    latestVersion: "0.9.6",
    updateAvailable: false,
    releaseUrl: null,
    releaseTag: "v0.9.6",
    assetName: null,
    assetSize: null,
    publishedAt: null,
    notes: null,
    source: null,
  }),
};

export const demoBridge = { ...fakeBridgeModule, ...extra } as typeof Bridge;
