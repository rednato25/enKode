import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../ErrorBoundary";

function Page({ broken }: { broken: boolean }) {
  if (broken) throw new Error("films is undefined");
  return <p>Page content</p>;
}

describe("ErrorBoundary", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps the rest of the window and recovers on another page", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = (broken: boolean, key: string) => (
      <>
        <button type="button">Pause</button>
        <ErrorBoundary what="This page" resetKey={key}>
          <Page broken={broken} />
        </ErrorBoundary>
      </>
    );
    const { rerender } = render(view(true, "tests"));
    expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("films is undefined");
    rerender(view(false, "encode"));
    expect(screen.getByText("Page content")).toBeTruthy();
  });

  it("closes the dialog that failed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const close = vi.fn();
    render(
      <ErrorBoundary what="This window" floating onClose={close}>
        <Page broken />
      </ErrorBoundary>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(close).toHaveBeenCalledOnce();
  });
});
