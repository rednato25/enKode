import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { useFollowTail } from "../../lib/useFollowTail";
import { JumpToLatest } from "../../components/JumpToLatest";
import { actionFor, fake } from "../../test/fakeBridge";
import { ALPHA, BETA, engineJob, filmPath, makeFilm, queueRunnerJob } from "../../test/fixtures";
import { activeTab, advance, renderApp, sidebarFilm, toasts } from "../../test/renderApp";

const ALPHA_DIR = filmPath(ALPHA);
const BETA_DIR = filmPath(BETA);
const REASON = "mux failed: no space left on E:";

async function withFeatures(...extra: string[]) {
  const { REQUIRED_FEATURES } = await import("../../lib/engine");
  fake.engineFeatures = [...REQUIRED_FEATURES, ...extra];
}

const openQueue = async (user: Awaited<ReturnType<typeof renderApp>>) => {
  await user.click(screen.getByRole("button", { name: /^Queue: / }));
  await screen.findByRole("heading", { name: "Encode queue" });
};

describe("failed queue entries", () => {
  const failBeta = () => {
    fake.queue = { ...fake.queue, txt: `# FAILED ${BETA_DIR}\n` };
    fake.answer = (args) =>
      args[1] === "list"
        ? { failed: [{ raw: BETA_DIR, reason: REASON, at: "2026-12-23 01:00:00", log: "E:\\logs\\beta.log" }] }
        : undefined;
  };

  it("are listed with their reason, and Retry puts them back", async () => {
    await withFeatures("queue_json", "queue_retry");
    fake.exitFor = (args) => (args[0] === "queue" ? "0" : null);
    failBeta();
    const user = await renderApp();
    await waitFor(() => expect(sidebarFilm("Beta Film").textContent).toContain(REASON));
    expect(fake.notifications).toEqual([]);
    await openQueue(user);
    const failed = screen.getByRole("region", { name: "Failed jobs" });
    expect(failed.textContent).toContain(REASON);
    // Beta has a finished video, so only audio and mux are left.
    await user.click(within(failed).getByRole("button", { name: "Retry audio + mux" }));
    await waitFor(() => expect(fake.queries).toContainEqual(["queue", "retry", BETA_DIR, "--no-start"]));
  });

  it("notify once when the queue goes on without them", async () => {
    await withFeatures("queue_json", "queue_retry");
    fake.queue = { txt: `${BETA_DIR}\n`, logTail: null, paused: false };
    fake.jobs = [queueRunnerJob()];
    await renderApp();
    failBeta();
    await advance(9000);
    expect(fake.notifications).toMatchObject([{ title: "Beta Film: failed in the queue", body: REASON, ok: false }]);
    await advance(9000);
    expect(fake.notifications).toHaveLength(1);
  });
});

describe("queue commands", () => {
  it("name the film they mean, and say when the queue changed", async () => {
    await withFeatures("queue_expect");
    fake.queue = { txt: `${ALPHA_DIR}\n${BETA_DIR}\n`, logTail: null, paused: true };
    fake.exitFor = () => "3";
    const user = await renderApp();
    await openQueue(user);
    await user.click(screen.getByRole("button", { name: /^Move Beta Film .* up$/ }));
    expect(actionFor("queue", "move")?.args).toEqual(["queue", "move", "2", "1", "--expect", BETA_DIR]);
    await waitFor(() => expect(toasts().join()).toContain("The queue changed in the meantime"));
  });

  it("start the runner quietly when the engine can", async () => {
    await withFeatures("queue_json");
    fake.exitFor = () => "0";
    fake.queue = { txt: `${BETA_DIR}\n`, logTail: null, paused: false };
    await renderApp();
    await waitFor(() =>
      expect(actionFor("queue", "run")?.args).toEqual(["queue", "run", "--auto", "--steps", "encode"]),
    );
  });
});

describe("the film header", () => {
  it("asks for a CRF after tests, and shows the queue place instead once queued", async () => {
    await withFeatures("rate_set");
    const { state } = fake.films[0];
    state.tests = { ...state.tests, logs: ["crf_18.log"], has_results: true, at: "2026-12-22 19:32:37" };
    fake.queue = { txt: null, logTail: null, paused: true };
    const user = await renderApp();
    await user.click(screen.getByRole("button", { name: "Choose CRF" }));
    expect(activeTab()).toBe("Tests");
    fake.queue = { txt: `${BETA_DIR}\n${ALPHA_DIR}\n`, logTail: null, paused: true };
    await advance(9000);
    await user.click(screen.getByRole("button", { name: "Queued #2" }));
    expect(await screen.findByRole("heading", { name: "Encode queue" })).toBeTruthy();
  });
});

describe("creating films", () => {
  it("is possible while an encode runs, with an engine that supports it", async () => {
    await withFeatures("suggest_names");
    fake.jobs = [engineJob({ dir: BETA_DIR, folder: BETA })];
    await renderApp();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create film" }).disabled).toBe(false);
  });

  it("waits for the job with an older engine", async () => {
    fake.jobs = [engineJob({ dir: BETA_DIR, folder: BETA })];
    await renderApp();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Create film" }).disabled).toBe(true);
  });
});

describe("the film list", () => {
  it("picks films with Ctrl and Shift and opens them in Batch", async () => {
    fake.films = [...fake.films, makeFilm({ folder: "Gamma.Film.2003.1080p.BluRay.x264-Clear", modified: 5 })];
    const user = await renderApp();
    await user.keyboard("{Shift>}");
    await user.click(sidebarFilm("Gamma Film"));
    await user.keyboard("{/Shift}");
    const bar = screen.getByRole("region", { name: "Selected films" });
    expect(bar.textContent).toContain("3 films");
    await user.keyboard("{Control>}");
    await user.click(sidebarFilm("Beta Film"));
    await user.keyboard("{/Control}");
    expect(bar.textContent).toContain("2 films");
    await user.click(within(bar).getByRole("button", { name: "Open in Batch" }));
    expect(document.querySelector("#window-context")?.textContent).toBe("Batch");
  });

  it("moves with Alt+arrows, opens the first match with Enter and tabs with Ctrl+number", async () => {
    const user = await renderApp();
    await user.keyboard("{Alt>}{ArrowDown}{/Alt}");
    expect(sidebarFilm("Beta Film").getAttribute("aria-current")).toBe("true");
    await user.type(screen.getByLabelText("Search films"), "alpha{Enter}");
    expect(sidebarFilm("Alpha Film").getAttribute("aria-current")).toBe("true");
    await user.keyboard("{Control>}2{/Control}");
    expect(activeTab()).toBe("Video");
  });
});

describe("following a log", () => {
  function Log({ text }: { text: string }) {
    const ref = useRef<HTMLDivElement>(null);
    const tail = useFollowTail(ref, text);
    return (
      <>
        <div data-testid="log" ref={ref} onScroll={tail.onScroll}>
          {text}
        </div>
        <JumpToLatest tail={tail} />
      </>
    );
  }

  it("stops when the reader scrolls up, until Jump to latest", () => {
    const { rerender } = render(<Log text="a" />);
    const log = screen.getByTestId("log");
    let height = 1000;
    Object.defineProperty(log, "scrollHeight", { get: () => height });
    Object.defineProperty(log, "clientHeight", { value: 200 });
    rerender(<Log text="ab" />);
    expect(log.scrollTop).toBe(1000);

    log.scrollTop = 300;
    fireEvent.scroll(log);
    height = 1200;
    rerender(<Log text="abc" />);
    expect(log.scrollTop).toBe(300);

    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    expect(log.scrollTop).toBe(1200);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });
});
