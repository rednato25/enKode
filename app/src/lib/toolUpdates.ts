import { beginToolUpdate, endToolUpdate, installToolAsset, probeTools, restoreToolFiles, runFilmJson, updatePipTool, type ToolProbeResult } from "./bridge";
import { versionIsCurrent, type DependencyDefinition } from "./dependencies";
import {
  currentLabel,
  fetchGithubRelease,
  fetchNewestTag,
  fetchPypiVersion,
  latestLabel,
  manualUpdateState,
  partOk,
  updateVersion,
  type DependencyStatus,
  type UpdateState,
} from "./dependencyUpdates";
import { errorText } from "./errors";
import { isUntested } from "./testedTools";
import { joinPath } from "./platform";
import type { BridgeSettings } from "./settings";
import type { ToolVersionMap } from "./toolPaths";

/** One tool with a newer version, for the short list and the dot in the title bar. */
export interface ToolUpdate {
  id: string;
  name: string;
  current: string;
  latest: string;
  /** Only the download page is known. */
  manual: boolean;
  /** Newer than the version enKode was last tested with. */
  untested?: boolean;
}

/** Replaces and tests tools while no job can start with them. */
export async function withToolsLocked<T>(settings: BridgeSettings, run: () => Promise<T>): Promise<T> {
  await beginToolUpdate(settings.filmPy, settings.workDir);
  try {
    return await run();
  } finally {
    await endToolUpdate();
  }
}

/** What an update replaced, for Undo. */
export interface PreviousTool {
  version: string;
  /** Empty for a pip package. */
  files: string[];
}

export async function probeDependencies(defs: readonly DependencyDefinition[]): Promise<DependencyStatus[]> {
  const results = await probeTools(
    defs.flatMap((def) => def.parts.map((part, index) => ({ id: `${def.id}:${index}`, path: part.path, args: part.args }))),
  );
  const byId = new Map(results.map((result) => [result.id, result]));
  return defs.map((def) => {
    const parts = def.parts.map((_, index) => byId.get(`${def.id}:${index}`));
    return {
      def,
      results: parts.filter((result): result is ToolProbeResult => Boolean(result)),
      ok: def.parts.every((part, index) => part.optional || partOk(parts[index], part.kind)),
      version: def.version(parts.map((result) => `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`)),
    };
  });
}

/** The newest version there is, and what is needed to install it. */
async function newest(def: DependencyDefinition, force: boolean) {
  const { update, newestTag } = def;
  if (newestTag) return { version: await fetchNewestTag(newestTag, force) };
  if (update?.provider === "pip") {
    if (!update.pipProject) throw new Error("No PyPI project configured.");
    return { version: await fetchPypiVersion(update.pipProject, force) };
  }
  if (!update?.repo || !update.assetPattern) throw new Error("No GitHub release recipe.");
  const release = await fetchGithubRelease(update.repo, force);
  const asset = release.assets.find((candidate) => update.assetPattern!.test(candidate.name));
  if (!asset) throw new Error(`Latest release ${release.tag} has no matching asset for this platform.`);
  return { version: release.tag, asset };
}

export async function checkTool(status: DependencyStatus, tracked: string | undefined, force = false): Promise<UpdateState> {
  const { def } = status;
  if (!def.update && !def.newestTag) return manualUpdateState(def);
  try {
    const { version: latest } = await newest(def, force);
    const installed = updateVersion(def, status, tracked);
    if (!installed) return { status: "untracked", latest };
    if (versionIsCurrent(latest, installed)) return { status: "current", latest };
    return { status: "available", latest, current: currentLabel(def, status, installed), manual: !def.update };
  } catch (caught) {
    return { status: "error", message: errorText(caught) };
  }
}

export async function checkTools(
  statuses: readonly DependencyStatus[],
  tracked: ToolVersionMap,
  force = false,
): Promise<Record<string, UpdateState>> {
  return Object.fromEntries(
    await Promise.all(
      statuses.map(async (status) => [status.def.id, await checkTool(status, tracked[status.def.id], force)] as const),
    ),
  );
}

/** deew asks for a recent truehdd and dee_shim, so those go first. */
const ORDER = ["truehdd", "dee_shim"];
const rank = (id: string) => (id === "deew" ? 9 : ORDER.includes(id) ? ORDER.indexOf(id) : 5);
export const inUpdateOrder = <T extends { id: string }>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => rank(a.id) - rank(b.id));

export function pendingUpdates(
  statuses: readonly DependencyStatus[],
  states: Record<string, UpdateState>,
  skipped: ToolVersionMap,
): ToolUpdate[] {
  const found = statuses.flatMap(({ def, ok }) => {
    const state = states[def.id];
    if (!ok || state?.status !== "available" || skipped[def.id] === state.latest) return [];
    return [{ id: def.id, name: def.name, current: state.current, latest: latestLabel(def, state.latest), manual: state.manual, untested: isUntested(def.id, state.latest) }];
  });
  return inUpdateOrder(found);
}

const dirOf = (path: string) => path.replace(/[\\/][^\\/]*$/, "");

export interface InstallContext {
  settings: BridgeSettings;
  /** The engine can try a tool on generated sound and picture. */
  canTest: boolean;
  /** Writes tool_paths.json, so the engine tests the same files. */
  syncPaths?: () => Promise<void>;
  onStep: (text: string) => void;
}

interface ToolCheck {
  id: string;
  ok: boolean;
  tests: { name: string; ok: boolean; error: string }[];
}

/** Why the installed tool does not do its job, or null; `tested` is false when there is no test for it. */
async function failedTest(
  def: DependencyDefinition,
  context: InstallContext,
): Promise<{ problem: string | null; tested: boolean }> {
  const { settings, canTest, syncPaths, onStep } = context;
  await syncPaths?.();
  if (!canTest) return { problem: null, tested: false };
  onStep("Testing it…");
  const [result] = await runFilmJson<ToolCheck[]>(settings.python, settings.filmPy, ["tool-check", def.id, "--json"]);
  if (!result || result.ok) return { problem: null, tested: Boolean(result?.tests.length) };
  const failed = result.tests.find((test) => !test.ok);
  return { problem: failed ? `${failed.name}: ${failed.error}` : "it does not work", tested: true };
}

/** Brings back what the last update replaced. */
export async function undoUpdate(def: DependencyDefinition, previous: PreviousTool, settings: BridgeSettings): Promise<void> {
  const { update } = def;
  if (update?.provider === "pip") {
    await updatePipTool(update.pipPython || settings.python, update.pipPackage!, update.pipConfig, previous.version);
  } else {
    await restoreToolFiles(previous.files);
  }
}

/** The update was tried and undone; `version` should not be offered again. */
export class RolledBack extends Error {
  readonly version: string;

  constructor(message: string, version: string) {
    super(message);
    this.version = version;
  }
}

/** Install the newest version, try it, and put the old one back when it fails. */
export async function installUpdate(
  status: DependencyStatus,
  tracked: string | undefined,
  context: InstallContext,
): Promise<{ version: string; previous: PreviousTool | null; tested: boolean }> {
  const { def } = status;
  const { update } = def;
  if (!update) throw new Error("This tool has no automatic update recipe.");
  const { version, asset } = await newest(def, false);
  const before = updateVersion(def, status, tracked);
  let files: string[] = [];
  context.onStep(status.ok ? "Updating…" : "Installing…");
  if (update.provider === "pip") {
    await updatePipTool(update.pipPython || context.settings.python, update.pipPackage!, update.pipConfig);
  } else {
    const { path: destination, args } = def.parts[0];
    files = [
      destination,
      ...(update.extraFiles ?? []).map((extra) => joinPath(dirOf(destination), extra.relativeDestination)),
    ];
    await installToolAsset({
      id: def.id,
      url: asset!.url,
      assetName: asset!.name,
      destination,
      fileName: update.fileName!,
      archive: Boolean(update.archive),
      pathSuffix: update.pathSuffix,
      extraFiles: update.extraFiles,
      sha256: asset!.sha256,
      testArgs: args.length ? args : undefined,
    });
  }
  const canUndo = status.ok && (files.length > 0 || Boolean(before));
  const previous = canUndo ? { version: before || "the version before", files } : null;
  const { problem, tested } = await failedTest(def, context).catch((caught: unknown) => ({
    problem: errorText(caught),
    tested: true,
  }));
  if (!problem) return { version, previous, tested };
  if (!previous) throw new Error(`${version} was installed, but its test failed (${problem}).`);
  context.onStep("Putting the old version back…");
  await undoUpdate(def, previous, context.settings);
  throw new RolledBack(`${version} failed its test (${problem}), so ${previous.version} was put back.`, version);
}
