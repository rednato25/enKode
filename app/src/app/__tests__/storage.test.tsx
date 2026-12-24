import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { REQUIRED_FEATURES } from "../../lib/engine";
import { fake } from "../../test/fakeBridge";
import { ALPHA, BETA, filmPath } from "../../test/fixtures";
import { renderApp, runCommand } from "../../test/renderApp";

const GB = 1024 ** 3;
const video = { path: "video.264", size: 40 * GB, kind: "video", mtime: 111 };
const sample = { path: "tests/crf_16.mkv", size: GB, kind: "test", mtime: 222 };
const plan = (folder: string, items: object[], reason = "") => ({
  dir: filmPath(folder),
  folder,
  eligible: !reason,
  reason,
  final: null,
  items,
  total: items.reduce((sum: number, item) => sum + (item as { size: number }).size, 0),
});

function withPlans() {
  fake.engineFeatures = [...REQUIRED_FEATURES, "cleanup"];
  fake.sizes = { [filmPath(ALPHA)]: { totalBytes: 60 * GB }, [filmPath(BETA)]: { totalBytes: 90 * GB } };
  fake.answer = (args) => {
    if (args[0] !== "cleanup") return undefined;
    if (args.includes("--apply")) {
      const { films } = JSON.parse(fake.payloads[fake.payloads.length - 1]) as { films: { dir: string; items: (typeof video)[] }[] };
      return {
        films: films.map(({ dir, items }) => ({
          dir,
          folder: ALPHA,
          freed: 0,
          results: items.map(({ path, size }) => ({ path, size, status: "skipped", reason: "the file changed" })),
        })),
      };
    }
    return { films: [plan(ALPHA, [video, sample]), plan(BETA, [], "the final was not verified since it last changed: run film verify")] };
  };
}
const applied = () => fake.queries.filter((args) => args.includes("--apply"));

describe("Storage", () => {
  it("deletes only the ticked kinds of the ticked films, after one confirmation", async () => {
    withPlans();
    const user = await renderApp();
    await runCommand(user, "Open Storage");
    const dialog = await screen.findByRole("dialog", { name: "Storage" });
    const alpha = await within(dialog).findByRole("checkbox", { name: "Clean up Alpha Film (2001)" });
    await waitFor(() => expect((alpha as HTMLInputElement).disabled).toBe(false));

    // Nothing is ticked, and a film that does not qualify says why.
    expect(within(dialog).getAllByRole<HTMLInputElement>("checkbox").some((box) => box.checked)).toBe(false);
    expect(within(dialog).getByRole<HTMLInputElement>("checkbox", { name: "Clean up Beta Film (2002)" }).disabled).toBe(true);
    expect(dialog.textContent).toContain("The final was not verified since it last changed. Verify it on the Final tab.");
    expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Delete…" }).disabled).toBe(true);

    await user.click(alpha);
    await user.click(within(dialog).getByRole("checkbox", { name: /^Video files of the encode/ }));
    await user.click(within(dialog).getByRole("button", { name: "Delete 40.0 GB from 1 film…" }));
    expect(applied()).toHaveLength(0);
    const confirm = await screen.findByRole("dialog", { name: "Delete 40.0 GB from 1 film?" });
    expect(confirm.textContent).toContain("video.264");
    expect(confirm.textContent).not.toContain("crf_16.mkv");

    await user.click(within(confirm).getByRole("button", { name: "Delete 40.0 GB from 1 film" }));
    await waitFor(() => expect(applied()).toEqual([["cleanup", "--apply", "@payload", "--json"]]));
    expect(JSON.parse(fake.payloads[0])).toEqual({ schema: 1, films: [{ dir: filmPath(ALPHA), items: [video] }] });
    expect(await screen.findByText(/video\.264: the file changed/)).toBeTruthy();
  });

  it("only shows sizes with an older engine", async () => {
    fake.sizes = { [filmPath(ALPHA)]: { totalBytes: 60 * GB } };
    const user = await renderApp();
    await runCommand(user, "Open Storage");
    const dialog = await screen.findByRole("dialog", { name: "Storage" });
    expect(await within(dialog).findByText("60.0 GB")).toBeTruthy();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(fake.queries.some((args) => args[0] === "cleanup")).toBe(false);
  });

  it("an unexpected engine answer is an error in the dialog, not a blank window", async () => {
    withPlans();
    fake.answer = (args) => (args[0] === "cleanup" ? {} : undefined);
    const user = await renderApp();
    await runCommand(user, "Open Storage");
    const dialog = await screen.findByRole("dialog", { name: "Storage" });
    await within(dialog).findByText(/unexpected clean-up plan/);
  });
});
