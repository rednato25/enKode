import { readTrackerFiles, writeTrackerFile } from "./bridge";
import { parseTrackerDatabase, serializeTrackerDatabase, type TrackerDatabase } from "./tracker";

let chain: Promise<unknown> = Promise.resolve();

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
