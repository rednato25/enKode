import { useMemo } from "react";
import type { Film } from "../data/types";
import {
  copySettingsArgs,
  parseFilmCheck,
  queueEncodesArgs,
  queuePlaces,
  queueTestsArgs,
  ratePair,
  type CopyField,
  type CopyRow,
  type FilmCheck,
} from "../lib/batch";
import { readMuxPreflight, readQueue, runFilmCommand } from "../lib/bridge";
import { errorText } from "../lib/errors";
import type { BridgeSettings } from "../lib/settings";
import { setArgs } from "./filmCommands";
import { runQuickAction } from "./quickAction";

/** A film with the CRF or bitrate the user has in the field. */
export interface RateEntry {
  film: Film;
  text: string;
}

/** Film id -> what went wrong; empty when everything worked. */
export type BatchErrors = Map<string, string>;

export interface FilmCheckResult extends FilmCheck {
  diskFree: number | null;
}

interface BatchActionsOptions {
  paths: BridgeSettings;
  films: Film[];
  /** Start the queue runner when it is neither paused nor running. */
  startQueue: () => void;
  refreshWorkspace: () => Promise<void>;
}

export type BatchActions = ReturnType<typeof useBatchActions>;

/** Commands over several films. None of them starts an encode without queueEncodes. */
export function useBatchActions({ paths, films, startQueue, refreshWorkspace }: BatchActionsOptions) {
  return useMemo(() => {
    const { python, filmPy, workDir } = paths;

    /** `film set` for each film, one after another. */
    const setRates = async (entries: readonly RateEntry[]): Promise<BatchErrors> => {
      const errors: BatchErrors = new Map();
      for (const { film, text } of entries) {
        try {
          await runFilmCommand(python, filmPy, setArgs(film.path!, [ratePair(film, text)]));
        } catch (caught) {
          errors.set(film.id, errorText(caught));
        }
      }
      return errors;
    };

    /** Queue one command for several films and report the films that did not get in. */
    const queueFilms = async (kind: "encode" | "test", targets: readonly Film[], args: string[]) => {
      const errors: BatchErrors = new Map();
      const result = await runQuickAction(paths, `queue-batch-${kind}`, args);
      const places = queuePlaces((await readQueue(workDir)).txt, films);
      for (const film of targets) {
        // Without a runner nothing can leave the queue, so a missing film was refused.
        if (result.exit !== "0" && !places.get(film.id)?.[kind]) errors.set(film.id, result.error);
      }
      if (errors.size < targets.length) startQueue();
      return errors;
    };

    return {
      checkFilm: async (film: Film): Promise<FilmCheckResult> => {
        const { check, diskFree } = await readMuxPreflight(python, filmPy, film.path!);
        const found = parseFilmCheck(`${check.stdout}\n${check.stderr}`);
        if (check.code !== 0 && !found.errors.length) {
          found.errors.push(check.stderr.trim().split("\n").pop() || `film check ended with code ${check.code}.`);
        }
        return { ...found, diskFree };
      },

      saveRates: async (entries: readonly RateEntry[]): Promise<BatchErrors> => {
        const errors = await setRates(entries);
        await refreshWorkspace();
        return errors;
      },

      queueTests: async (targets: readonly Film[], crfs: string): Promise<BatchErrors> => {
        const errors = await queueFilms("test", targets, queueTestsArgs(targets.map((film) => film.path!), crfs));
        await refreshWorkspace();
        return errors;
      },

      /**
       * After the user confirmed the list: save every CRF, which records it as
       * chosen now, then queue the films in this order. A film whose CRF could
       * not be saved is not queued.
       */
      queueEncodes: async (entries: readonly RateEntry[]): Promise<BatchErrors> => {
        const errors = await setRates(entries);
        const targets = entries.map((entry) => entry.film).filter((film) => !errors.has(film.id));
        if (targets.length) {
          const refused = await queueFilms("encode", targets, queueEncodesArgs(targets.map((film) => film.path!)));
          refused.forEach((error, id) => errors.set(id, error));
        }
        await refreshWorkspace();
        return errors;
      },

      copySettings: async (source: Film, targets: readonly Film[], fields: readonly CopyField[]) => {
        const args = copySettingsArgs(source.path!, targets.map((film) => film.path!), fields);
        // 1 and 2: some films failed; the rows say which and why.
        const output = await runFilmCommand(python, filmPy, args, { okCodes: [0, 1, 2] });
        let rows: CopyRow[];
        try {
          rows = JSON.parse(output) as CopyRow[];
        } catch {
          throw new Error(output.trim().replace(/^ERROR:\s*/, "") || "The settings could not be copied.");
        }
        await refreshWorkspace();
        return rows;
      },
    };
  }, [films, paths, refreshWorkspace, startQueue]);
}
