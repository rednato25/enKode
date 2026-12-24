export type FinalTagSaving = "save" | "saveApply" | null;
export type FinalTagPrimaryKind = "save" | "saveApply" | "apply";

export interface FinalTagActionPlan {
  primary: {
    kind: FinalTagPrimaryKind;
    label: string;
    disabled: boolean;
    reason: string | null;
  };
  saveOnly: { disabled: boolean; reason: string | null } | null;
  note: string;
}

/**
 * Decide the one primary Tags action for the film's actual state.
 * Saving and applying are two engine commands: `film set` then `film tags`.
 */
export function finalTagActionPlan(input: {
  hasFinal: boolean;
  hasTags: boolean;
  dirty: boolean;
  errors: boolean;
  canSave: boolean;
  busy: boolean;
  saving: FinalTagSaving;
  blockedReason?: string | null;
}): FinalTagActionPlan {
  const { hasFinal, hasTags, dirty, errors, canSave, busy, saving, blockedReason } = input;
  if (saving === "saveApply") {
    return {
      primary: { kind: "saveApply", label: "Saving & applying…", disabled: true, reason: null },
      saveOnly: null,
      note: "Saving IDs to film.json, then applying them to the final MKV…",
    };
  }
  if (saving === "save") {
    return {
      primary: { kind: "save", label: "Saving IDs…", disabled: true, reason: null },
      saveOnly: null,
      note: "Saving IDs to film.json…",
    };
  }
  const notBusyReason = busy ? "Wait for the selected film's job to finish." : null;
  if (!hasFinal) {
    return {
      primary: {
        kind: "save",
        label: "Save IDs",
        disabled: !canSave,
        reason: notBusyReason ?? (errors ? "Fix the tag errors first." : null),
      },
      saveOnly: null,
      note: "Save IDs now. Apply tags becomes available after the final MKV exists.",
    };
  }
  if (!dirty) {
    const reason = notBusyReason ??
      blockedReason ??
      (!hasTags ? "Set and save both IMDb and TMDb IDs before applying tags." : null);
    return {
      primary: {
        kind: "apply",
        label: "Apply tags to MKV",
        disabled: reason !== null,
        reason,
      },
      saveOnly: null,
      note: hasTags
        ? "IDs are saved. Apply them to the final MKV."
        : "Set and save IMDb and TMDb IDs before applying tags.",
    };
  }
  if (canSave && hasTags && !blockedReason) {
    return {
      primary: {
        kind: "saveApply",
        label: "Save & apply tags",
        disabled: false,
        reason: null,
      },
      saveOnly: { disabled: false, reason: null },
      note: "Saves IDs to film.json, then writes them to the final MKV.",
    };
  }
  const reason = notBusyReason ??
    (!errors ? null : "Fix the tag errors first.") ??
    (blockedReason ? "Apply tags waits for the running job; IDs can be saved now." : null);
  return {
    primary: {
      kind: "save",
      label: "Save IDs",
      disabled: !canSave,
      reason: reason ?? (canSave ? null : "No valid ID changes to save."),
    },
    saveOnly: null,
    note: blockedReason
      ? "IDs can be saved now. Apply tags waits for the running job."
      : hasTags
        ? "Save IDs, then apply them to the final MKV."
        : "IMDb and TMDb IDs are required before applying tags.",
  };
}
