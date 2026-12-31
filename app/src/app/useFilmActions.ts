import { useMemo } from "react";
import type { Film, TestRowData } from "../data/types";
import {
  IS_DESKTOP,
  openFolder,
} from "../lib/bridge";
import { cropPreviewArgs, sourceViewArgs } from "../lib/cropPreview";
import { deinterlaceArgs } from "../lib/deinterlace";
import { normalizePath } from "../lib/engine";
import { errorText } from "../lib/errors";
import { joinPath } from "../lib/platform";
import type { QuickRow } from "../lib/quickCompare";
import type { SampleRequest } from "../lib/queue";
import type { BridgeSettings } from "../lib/settings";
import { testSettingsForEncode } from "../lib/testSettings";
import { updateTrackerDescription } from "../lib/tracker";
import { changeTracker } from "../lib/trackerSync";
import type { Crop } from "../lib/videoGeometry";
import type { FinalActionKey, FinalRunOptions } from "../screens/FinalScreen";
import {
  addAudioArgs,
  audioArgs,
  discoverSubtitlesArgs,
  edgesArgs,
  encodeArgs,
  type EncodeOptions,
  finalCommand,
  importSourceSubtitlesArgs,
  muxArgs,
  removeSubtitlesArgs,
  renameArgs,
  quickCompareArgs,
  runTestsArgs,
  setArgs,
  setVideoArgs,
} from "./filmCommands";
import type { ActionKind } from "./types";
import type { FilmCompareController } from "./useFilmCompare";
import type { VsviewController } from "./useVsviewLoad";
import type { StartAction, StartOptions } from "./useJobRunner";
import type { RequestMuxPreflight } from "./useMuxPreflight";

interface FilmActionsOptions {
  film: Film | undefined;
  films: readonly Film[];
  paths: BridgeSettings;
  startAction: StartAction;
  startCompare: FilmCompareController["start"];
  requestPreflight: RequestMuxPreflight;
  /** Leave the "encode again" form once an encode starts. */
  closeReencode: () => void;
  pushToast: (message: string) => void;
  openVsView: VsviewController["open"];
  refreshWorkspace: () => Promise<void>;
}

let seriesRefresh: number | undefined;

export type FilmActions = ReturnType<typeof useFilmActions>;

/** Everything the tabs can do with the selected film. */
export function useFilmActions({
  film,
  films,
  paths: { vsview, workDir },
  startAction,
  startCompare,
  requestPreflight,
  closeReencode,
  pushToast,
  openVsView,
  refreshWorkspace,
}: FilmActionsOptions) {
  return useMemo(() => {
    const dir = film?.path;

    const start = (
      label: string,
      kind: ActionKind,
      args: (dir: string) => string[],
      options?: StartOptions,
    ) => {
      if (dir) void startAction(label, kind, args(dir), options);
    };
    /** Writes a script and opens VSView: safe beside another film's encode, so it runs in the lane of Compare. */
    const preview = (label: string, args: (dir: string) => string[]) => {
      if (film?.path) void startCompare(film, args(film.path), { label, log: false });
    };
    /**
     * Resolves once film.py has written the values and the film shows them.
     * An editor that is released earlier would send its changes a second time.
     */
    const save = async (label: string, args: (dir: string) => string[]): Promise<boolean> => {
      if (!dir || !(await startAction(label, "write", args(dir), { waitForExit: true }))) return false;
      await refreshWorkspace();
      return true;
    };

    const openScript = (...script: string[]) => {
      if (!IS_DESKTOP || !dir) {
        pushToast("VSView only opens in the desktop app.");
        return;
      }
      void openVsView(vsview, joinPath(dir, ...script)).catch((caught: unknown) => {
        pushToast(`Could not open VSView: ${errorText(caught)}`);
      });
    };

    const openCompareScript = () => {
      const files = new Set((film?.testFiles ?? []).map((file) => file.toLowerCase()));
      // Through the engine, which first renews the script: the ones in older films are copies of an old version.
      if (files.has("compare_files.vpy")) preview("Open the tests in VSView", (path) => ["view", "tests/compare_files.vpy", "--dir", path]);
      else openScript("video.vpy");
    };

    const mux = (pgs: boolean | null) => {
      if (!dir) return;
      requestPreflight("mux", () => {
        void startAction("Run mux", "final", muxArgs(dir, pgs));
      });
    };

    const runFinal = (action: FinalActionKey, options?: FinalRunOptions) => {
      const command = film ? finalCommand(film, action, options) : null;
      if (!film || !command) return;
      // The log would cover the offsets just when they are needed; a failure opens it by itself.
      if (action === "compare") void startCompare(film, command.args, { log: false });
      else void startAction(command.label, "final", command.args);
    };

    const openFolderAt = (path: string | undefined) => {
      if (!IS_DESKTOP || !path) {
        pushToast("The folder only opens in the desktop app.");
        return;
      }
      void openFolder(path).catch((caught: unknown) => {
        pushToast(`Could not open the folder: ${errorText(caught)}`);
      });
    };

    return {
      openFolder: () => openFolderAt(dir),
      openFolderAt,
      rename: (name?: string) => save("Rename release", (path) => renameArgs(path, name)),
      openVideoScript: () => openScript("video.vpy"),
      openCompareScript,

      // Video
      saveVideo: (pairs: string[]) => save("Save video", (path) => setVideoArgs(path, pairs)),
      runEdges: () => start("Detect dirty lines", "final", (path) => edgesArgs(path)),
      clearEdges: () =>
        start("Clear dirty lines", "final", (path) => edgesArgs(path, "--clear")),
      viewEdges: () => preview("View dirty lines", (path) => edgesArgs(path, "--view")),
      viewSource: () => preview("View source", sourceViewArgs),
      previewCrop: (crop: Crop, width: number, height: number, resize: string) =>
        preview("Before/after crop", (path) => cropPreviewArgs(path, crop, width, height, resize)),
      analyzeDeinterlace: () =>
        start("Analyze source fields", "final", (path) => deinterlaceArgs(path, "analyze")),
      analyzeDeinterlaceThorough: () =>
        start("Analyze source fields thoroughly", "final", (path) => deinterlaceArgs(path, "thorough")),
      applyDeinterlace: () =>
        start("Apply recommended deinterlace", "final", (path) => deinterlaceArgs(path, "apply")),
      previewDeinterlace: () => preview("Deinterlace proof", (path) => ["deinterlace", "--preview", "--dir", path]),

      // Tests
      runTests: (value: string, variants: string[], mode: "crf" | "bitrate" = "crf", sample?: SampleRequest) =>
        start("Run tests", "test", (path) => runTestsArgs(path, value, variants, mode, sample)),
      runQuickCompare: (variants: string[]) =>
        start("Compare settings", "test", (path) => quickCompareArgs(path, variants)),
      openQuickCompare: () => preview("Open the comparison in VSView", (path) => ["view", "tests/quick/compare_files.vpy", "--dir", path]),
      /** The CRF stays: it is chosen from the tests of the new settings. */
      applyQuickSettings: (row: QuickRow) =>
        save("Use these settings", (path) =>
          setVideoArgs(path, testSettingsForEncode(row.changes, null, null, undefined, film?.videoConfig?.x265_extra)),
        ),
      makeEncoderDefault: async (row: QuickRow): Promise<boolean> => {
        const codec = film?.codec ?? "x264";
        const saved = await save("Save encoder defaults", () => ["encoder-defaults", "--set-json", JSON.stringify({ [codec]: row.tune })]);
        if (saved) pushToast(`New ${codec} films start with ${row.changes.join(", ")}.`);
        return saved;
      },
      applyCrf: (crf: string) => save(`Use CRF ${crf}`, (path) => setArgs(path, [`crf=${crf}`])),
      applyTestSettings: (row: TestRowData): Promise<boolean> => {
        if (!film?.videoConfig) return Promise.resolve(false);
        const pairs = testSettingsForEncode(
          row.settings,
          row.crf,
          row.bitrate,
          film.videoConfig.rc,
          film.videoConfig.x265_extra,
        );
        return pairs.length
          ? save("Use test settings", (path) => setVideoArgs(path, pairs))
          : Promise.resolve(true);
      },

      // Encode
      startEncode: (options: EncodeOptions) => {
        if (!dir) return;
        const run = () => {
          closeReencode();
          void startAction("Start encode", "encode", encodeArgs(dir, options));
        };
        requestPreflight("encode", run, {
          resume: options.resume,
          noMux: options.noMux,
          encodeCrf:
            options.crf !== null && Number.isFinite(Number(options.crf)) ? Number(options.crf) : null,
        });
      },

      // Audio
      saveAudio: (pairs: string[]) => save("Save audio", (path) => setArgs(path, pairs)),
      addAudio: (files: string[]) =>
        files.length ? save("Add audio", (path) => addAudioArgs(path, files)) : Promise.resolve(true),
      runAudio: () => start("Run audio", "final", audioArgs),

      // Subtitles
      saveSubtitles: (pairs: string[]) => save("Save subtitles", (path) => setArgs(path, pairs)),
      discoverSubtitles: () => start("Discover subtitles", "write", discoverSubtitlesArgs),
      importSourceSubtitles: () => start("Import from source", "write", importSourceSubtitlesArgs),
      removeSubtitles: (indexes: number[]) => {
        if (!indexes.length) return;
        start("Remove selected subtitles", "write", (path) => removeSubtitlesArgs(path, indexes));
      },

      // Mux
      saveMux: (pairs: string[]) => save("Save mux", (path) => setArgs(path, pairs)),
      runMux: () => mux(null),
      /** Mux with a PGS choice for this run only; null keeps the saved policy. */
      muxWithPgs: mux,

      // Final
      runFinal,
      /** The form or the text editor wrote descriere.txt: the tracker keeps the same text. */
      descriptionSaved: (filmDirs: string[], text: string) => {
        // The app only follows the selected film on its own; the other episodes changed too.
        if (filmDirs.length > 1) {
          window.clearTimeout(seriesRefresh);
          seriesRefresh = window.setTimeout(() => void refreshWorkspace(), 1500);
        }
        const written = new Set(filmDirs.map(normalizePath));
        const ids = films.filter((item) => written.has(normalizePath(item.path))).map((item) => item.release ?? item.id);
        void changeTracker(workDir, (database) => {
          const now = new Date().toISOString();
          return ids.reduce((next, id) => updateTrackerDescription(next, id, text, now), database);
        }).catch((caught: unknown) => {
          pushToast(`The description is saved, but not its copy in the tracker: ${errorText(caught)}`);
        });
      },


      /** Create film outside the desktop app: there is nothing to open. */
      runLabel: (label: string) => pushToast(`${label}: only available in the desktop app.`),
    };
  }, [
    closeReencode,
    film,
    films,
    pushToast,
    openVsView,
    refreshWorkspace,
    requestPreflight,
    startAction,
    startCompare,
    vsview,
    workDir,
  ]);
}
