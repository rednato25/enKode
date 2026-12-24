import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Film } from "../data/types";
import { folderSizes, runFilmJson, type FolderSizes } from "./bridge";
import { errorText } from "./errors";
import { sortStorage, type CleanupPlan, type CleanupResult, type StorageRow } from "./storage";

interface StorageOptions {
  films: readonly Film[];
  python: string;
  filmPy: string;
  /** The engine has `film cleanup`. */
  cleanup: boolean;
}

/** Folders measured at the same time: more only makes one disk seek. */
const WORKERS = 3;

/** Measures every film folder, then asks the engine what can go. Reads only, until `apply`. */
export function useStorage({ films, python, filmPy, cleanup }: StorageOptions) {
  // The list of the moment the dialog opened: rows must not move while the user ticks them.
  const [shown] = useState(() => films.filter((film) => film.path));
  const [sizes, setSizes] = useState<ReadonlyMap<string, FolderSizes>>(new Map());
  const [plans, setPlans] = useState<ReadonlyMap<string, CleanupPlan>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [planning, setPlanning] = useState(cleanup);
  const alive = useRef(true);

  const measure = useCallback(async (dirs: readonly string[]) => {
    const waiting = [...dirs];
    const work = async () => {
      for (let dir = waiting.shift(); dir && alive.current; dir = waiting.shift()) {
        const [found] = await folderSizes([dir]);
        if (alive.current && found) setSizes((current) => new Map(current).set(found.filmDir, found));
      }
    };
    await Promise.all(Array.from({ length: WORKERS }, work));
  }, []);

  const plan = useCallback(
    async (dirs: readonly string[]) => {
      if (!cleanup || !dirs.length) return;
      const found = await runFilmJson<{ films: CleanupPlan[] }>(python, filmPy, [
        "cleanup",
        "--json",
        ...dirs.flatMap((dir) => ["--dir", dir]),
      ]);
      if (!Array.isArray(found?.films)) throw new Error("The engine returned an unexpected clean-up plan.");
      if (alive.current) setPlans((current) => new Map([...current, ...found.films.map((item) => [item.dir, item] as const)]));
    },
    [cleanup, filmPy, python],
  );

  const load = useCallback(
    async (dirs: readonly string[]) => {
      setError(null);
      setPlanning(cleanup);
      const results = await Promise.allSettled([measure(dirs), plan(dirs)]);
      if (!alive.current) return;
      setPlanning(false);
      const failed = results.find((result) => result.status === "rejected");
      if (failed) setError(errorText(failed.reason));
    },
    [cleanup, measure, plan],
  );

  useEffect(() => {
    alive.current = true;
    void load(shown.map((film) => film.path!));
    return () => {
      alive.current = false;
    };
  }, [load, shown]);

  /** Deletes exactly these files; the engine checks each one again first. */
  const apply = useCallback(
    async (chosen: readonly CleanupPlan[], recycle: boolean): Promise<CleanupResult[]> => {
      const payload = JSON.stringify({ schema: 1, films: chosen.map(({ dir, items }) => ({ dir, items })) });
      const args = ["cleanup", "--apply", "@payload", ...(recycle ? ["--recycle"] : []), "--json"];
      const { films: done } = await runFilmJson<{ films: CleanupResult[] }>(python, filmPy, args, { payload });
      void load(chosen.map(({ dir }) => dir));
      return done;
    },
    [filmPy, load, python],
  );

  const rows = useMemo<StorageRow[]>(
    () =>
      sortStorage(
        shown.map((film) => ({
          film,
          dir: film.path!,
          sizes: sizes.get(film.path!) ?? null,
          plan: plans.get(film.path!) ?? null,
        })),
      ),
    [plans, shown, sizes],
  );
  return { rows, planning, error, apply, reload: () => void load(shown.map((film) => film.path!)) };
}
