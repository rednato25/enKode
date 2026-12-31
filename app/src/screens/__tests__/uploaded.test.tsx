import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { UploadedMark } from "../../components/final/UploadedMark";
import { ToastProvider } from "../../components/Toast";
import { fake } from "../../test/fakeBridge";
import { testFilm } from "../../test/testFilm";

describe("Mark uploaded", () => {
  it("writes the date into the tracker, also of a film it has never seen, and clears it", async () => {
    const user = userEvent.setup();
    const film = { ...testFilm(), hasFinal: true };
    render(<ToastProvider><UploadedMark film={film} workDir="E:\\work" /></ToastProvider>);
    await user.click(await screen.findByRole("button", { name: "Mark uploaded" }));
    const button = await screen.findByRole("button", { name: /^Uploaded / });
    const entry = () => JSON.parse(fake.tracker.tracker!).entries.find((item: { id: string }) => item.id === (film.release ?? film.id));
    expect(entry().uploadedAt).toMatch(/^20\d\d-/);
    await user.click(button);
    await waitFor(() => expect(entry().uploadedAt).toBeUndefined());
  });
});
