import { useCallback, useState } from "react";
import { getActiveEditor } from "../lib/editorGuard";

export interface LeaveRequest {
  /** Name of the editor with unsaved changes. */
  label: string;
  /** The app is closing, not just changing screens. */
  closing?: boolean;
  /** What to do once the changes are saved or discarded. */
  action: () => void;
}

export type LeaveGuardController = ReturnType<typeof useLeaveGuard>;

/** Asks Save / Discard / Cancel before leaving an editor with unsaved changes. */
export function useLeaveGuard() {
  const [request, setRequest] = useState<LeaveRequest | null>(null);
  const [saving, setSaving] = useState(false);

  /** Run `action` now, or after the user has dealt with the unsaved changes. */
  const guard = useCallback((action: () => void) => {
    const editor = getActiveEditor();
    if (editor?.dirty) {
      setRequest({ label: editor.label, action });
      return;
    }
    action();
  }, []);

  const saveAndLeave = useCallback(async () => {
    const editor = getActiveEditor();
    if (!editor?.canSave || !request) return;
    setSaving(true);
    try {
      const ok = await editor.save();
      if (ok === false) return;
    } finally {
      setSaving(false);
    }
    setRequest(null);
    request.action();
  }, [request]);

  const discardAndLeave = useCallback(() => {
    if (saving) return;
    getActiveEditor()?.discard();
    setRequest(null);
    request?.action();
  }, [request, saving]);

  const cancel = useCallback(() => {
    if (!saving) setRequest(null);
  }, [saving]);

  return { request, setRequest, saving, guard, saveAndLeave, discardAndLeave, cancel };
}
