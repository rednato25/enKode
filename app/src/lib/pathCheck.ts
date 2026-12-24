import type { ToolProbeResult } from "./bridge";

export type PathKey = "workDir" | "toolsDir" | "python" | "filmPy" | "vsview";

export interface PathField {
  key: PathKey;
  label: string;
  kind: "dir" | "file";
  required: boolean;
}

export const PATH_FIELDS: readonly PathField[] = [
  { key: "workDir", label: "Work folder", kind: "dir", required: true },
  { key: "toolsDir", label: "Tools folder", kind: "dir", required: true },
  { key: "python", label: "Python", kind: "file", required: true },
  { key: "filmPy", label: "film.py", kind: "file", required: true },
  { key: "vsview", label: "VSView", kind: "file", required: false },
];

/** One sentence on what is wrong with a path; undefined when it is fine or cannot be judged. */
export function pathProblem(
  { kind, required }: PathField,
  value: string,
  found: Pick<ToolProbeResult, "exists" | "isFile" | "isDir"> | undefined,
): string | undefined {
  if (!value) return required ? "Enter a path." : undefined;
  // "python3" is looked up in PATH, not on disk.
  if (kind === "file" && !/[\\/]/.test(value)) return undefined;
  if (!found) return undefined;
  if (!found.exists) return kind === "dir" ? "This folder does not exist." : "This file does not exist.";
  if (kind === "dir" && !found.isDir) return "This is a file. Enter the folder.";
  if (kind === "file" && !found.isFile) return "This is a folder. Enter the file.";
  return undefined;
}
