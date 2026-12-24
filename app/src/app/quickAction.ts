import { readActionExit, readActionLog, startFilmAction } from "../lib/bridge";
import { normalizeActionLog } from "../lib/logText";
import type { BridgeSettings } from "../lib/settings";
import { wait } from "./helpers";

export interface QuickResult {
  /** null: still running after the wait. */
  exit: string | null;
  /** The ERROR lines of the log, or its last line, when the command did not succeed. */
  error: string;
}

/** Run a short film.py command that is not a query (`queue add`, `queue addtest`) and wait for it. */
export async function runQuickAction(
  paths: Pick<BridgeSettings, "python" | "filmPy" | "workDir">,
  name: string,
  args: string[],
  timeoutMs = 60_000,
): Promise<QuickResult> {
  const started = await startFilmAction(
    `${name}-${Date.now()}`,
    paths.python,
    paths.filmPy,
    paths.workDir,
    args,
  );
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const exit = (await readActionExit(started.exitPath))?.trim() ?? null;
    if (exit === "0") return { exit, error: "" };
    if (exit !== null) {
      const lines = normalizeActionLog((await readActionLog(started.logPath, 40).catch(() => null)) ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const errors = lines.filter((line) => /^error:/i.test(line)).map((line) => line.replace(/^error:\s*/i, ""));
      return { exit, error: errors.join(" ") || lines[lines.length - 1] || `film.py ended with code ${exit}.` };
    }
    await wait(120);
  }
  return { exit: null, error: "The command is still running." };
}
