import { describe, expect, it } from "vitest";
import { canCancelJob, jobCancelDialog } from "../jobCancel";

const target = {
  filmId: "film-1",
  filmTitle: "Example Film",
  label: "Run mux",
  pid: 1234,
};

describe("job cancellation", () => {
  it("allows cancelling app-run encode, test and final commands only", () => {
    expect(canCancelJob("encode")).toBe(true);
    expect(canCancelJob("test")).toBe(true);
    expect(canCancelJob("final")).toBe(true);
    expect(canCancelJob("new")).toBe(false);
    expect(canCancelJob("write")).toBe(false);
    expect(canCancelJob("queue")).toBe(false);
  });

  it("describes mux cancellation without promising a complete MKV", () => {
    const dialog = jobCancelDialog(target, "final");
    expect(dialog.title).toBe("Cancel job");
    expect(dialog.confirmLabel).toBe("Cancel job");
    expect(dialog.cancelLabel).toBe("Keep running");
    expect(dialog.description).toContain("Example Film” — Run mux");
    expect(dialog.description).toContain("mux stops");
    expect(dialog.description).toContain("incomplete");
  });

  it("describes audio cancellation and keeps completed tracks", () => {
    const dialog = jobCancelDialog({ ...target, label: "Run audio" }, "final");
    expect(dialog.description).toContain("Audio conversion stops");
    expect(dialog.description).toContain("already finished remain");
  });

  it("explains lost encode progress and completed tests", () => {
    expect(jobCancelDialog({ ...target, label: "Start encode" }, "encode").description)
      .toContain("Progress from this run is lost");
    expect(jobCancelDialog({ ...target, label: "Run tests" }, "test").description)
      .toContain("Tests already completed");
  });

  it("covers other final commands with a generic, safe consequence", () => {
    const dialog = jobCancelDialog({ ...target, label: "Verify final" }, "final");
    expect(dialog.description).toContain("Finished output stays on disk");
    expect(dialog.description).toContain("can be rerun");
  });
});
