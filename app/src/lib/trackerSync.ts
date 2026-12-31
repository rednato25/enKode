import { readTrackerFiles, writeTrackerFile } from "./bridge";
import type { Film } from "../data/types";
import { mergeTrackerDatabase, parseTrackerDatabase, serializeTrackerDatabase, type TrackerDatabase } from "./tracker";

let chain: Promise<unknown> = Promise.resolve();

/** When a release was marked as uploaded, or undefined. */
export async function uploadedAt(workDir: string, id: string): Promise<string | undefined> {
  const { tracker } = await readTrackerFiles(workDir);
  return tracker ? parseTrackerDatabase(tracker).entries.find((entry) => entry.id === id)?.uploadedAt : undefined;
}

/** Marks a release, also when the tracker has never seen it; its record is made from the film then. */
export function markUploaded(workDir: string, film: Film, at: string | undefined): Promise<void> {
  const id = film.release ?? film.id;
  const run = chain.then(async () => {
    const { tracker, releases } = await readTrackerFiles(workDir);
    const { database } = mergeTrackerDatabase(parseTrackerDatabase(tracker), [film], releases, new Date().toISOString(), false);
    const entries = database.entries.map((entry) => (entry.id === id ? { ...entry, uploadedAt: at } : entry));
    await writeTrackerFile(workDir, serializeTrackerDatabase({ ...database, entries, updatedAt: new Date().toISOString() }));
  });
  chain = run.catch(() => undefined);
  return run;
}

/**
 * Change _tracker.json in place. Changes run one after the other, so two of them
 * cannot overwrite each other. Return the same database to write nothing.
 */
export function changeTracker(
  workDir: string,
  change: (database: TrackerDatabase) => TrackerDatabase,
): Promise<void> {
  const run = chain.then(async () => {
    if (!workDir) return;
    const { tracker } = await readTrackerFiles(workDir);
    if (!tracker) return;
    const database = parseTrackerDatabase(tracker);
    const next = change(database);
    if (next !== database) await writeTrackerFile(workDir, serializeTrackerDatabase(next));
  });
  chain = run.catch(() => undefined);
  return run;
}
