import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PATH_FIELDS, pathProblem } from "../../lib/pathCheck";
import { SettingsDialog } from "../SettingsDialog";

const settings = {
  workDir: "E:\\work",
  toolsDir: "E:\\tools",
  filmPy: "E:\\tools\\film.py",
  python: "python3",
  vsview: "",
  notifications: false,
  tmdbApiKey: "secret-key",
  tvdbApiKey: "",
};
const engine = { info: null, ready: false, issues: [], error: null };
const open = (props: object = {}) =>
  render(
    <SettingsDialog settings={settings} engine={engine} platform="windows" onClose={() => {}} onReport={() => {}} onSave={() => {}} {...props} />,
  );

describe("SettingsDialog", () => {
  it("masks API keys until they are shown", async () => {
    const user = userEvent.setup();
    open({ initialTab: "apikeys" });
    const key = screen.getByLabelText<HTMLInputElement>("TMDb key (v3)");
    expect(key.type).toBe("password");
    await user.click(screen.getByRole("button", { name: "Show TMDb key (v3)" }));
    expect(key.type).toBe("text");
    await user.click(screen.getByRole("button", { name: "Hide TMDb key (v3)" }));
    expect(key.type).toBe("password");
  });

  it("says next to the field which path does not exist", async () => {
    open();
    // The fake shell finds nothing. "python3" comes from PATH and VSView is optional.
    await waitFor(() => expect(screen.getAllByText("This folder does not exist.")).toHaveLength(2));
    expect(screen.getAllByText("This file does not exist.")).toHaveLength(1);
    expect(screen.getByLabelText("Work folder").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Python").getAttribute("aria-invalid")).toBe("false");
  });

  it("asks before edits are thrown away, and closes at once without edits", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    open({ onClose });
    await user.type(screen.getByLabelText("Work folder"), "2");
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("pathProblem", () => {
  const [folder, , file] = PATH_FIELDS;
  const found = (kind: "file" | "dir" | null) => ({ exists: kind !== null, isFile: kind === "file", isDir: kind === "dir" });
  it.each([
    [folder, "", null, "Enter a path."],
    [folder, "E:\\x", "file", "This is a file. Enter the folder."],
    [file, "E:\\x", "dir", "This is a folder. Enter the file."],
    [file, "/usr/bin/python3", "file", undefined],
    [folder, "E:\\x", "dir", undefined],
  ] as const)("%#", (field, value, kind, problem) => expect(pathProblem(field, value, found(kind))).toBe(problem));
});
