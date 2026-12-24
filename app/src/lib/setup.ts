import type { BridgeSettings } from "./settings";
import { joinPath } from "./platform";
import type { ToolPathOverrides } from "./toolPaths";

export interface SetupResult {
  paths: Pick<BridgeSettings, "toolsDir" | "workDir" | "filmPy" | "python" | "vsview">;
  /** The other keys of tool_paths.json, which Settings writes back when it saves. */
  overrides: ToolPathOverrides;
}

/** What the setup wrote in tool_paths.json, as the settings of the app. */
export function settingsFromSetup(json: string): SetupResult {
  const data = JSON.parse(json) as Record<string, unknown>;
  const { tools_dir, work_dir, python, vsview, ...rest } = data;
  if (typeof tools_dir !== "string" || typeof work_dir !== "string" || typeof python !== "string") {
    throw new Error("The setup did not finish: tool_paths.json is not complete.");
  }
  return {
    paths: {
      toolsDir: tools_dir,
      workDir: work_dir,
      filmPy: joinPath(tools_dir, "film.py"),
      python,
      vsview: typeof vsview === "string" ? vsview : "",
    },
    overrides: Object.fromEntries(Object.entries(rest).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
  };
}