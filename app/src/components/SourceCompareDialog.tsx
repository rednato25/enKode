import { useCallback, useEffect, useId, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { open } from "@tauri-apps/plugin-dialog";
import {
  findSourceOffset,
  IS_DESKTOP,
  startSourceCompare,
  type SourceCompareStart,
} from "../lib/bridge";
import {
  isSourceVideo,
  makeSourceCompareRow,
  normalizeSourceCrop,
  parseSourceOffset,
  SOURCE_VIDEO_EXTENSIONS,
  sourceCompareProblem,
  type SourceCompareDraft,
  type SourceCompareRow,
} from "../lib/sourceCompare";
import { errorText } from "../lib/errors";
import { sourceCompareTitle } from "../lib/sourceCompareTask";
import { Button } from "./Button";
import { Field } from "./Field";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

interface SourceCompareDialogProps {
  toolsDir: string;
  python: string;
  ffms2Plugin: string;
  initialDraft: SourceCompareDraft;
  onStarted: (started: SourceCompareStart, title: string, draft: SourceCompareDraft) => void;
  onClose: () => void;
}

function sourceLetter(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
}

export function SourceCompareDialog({
  toolsDir,
  python,
  ffms2Plugin,
  initialDraft,
  onStarted,
  onClose,
}: SourceCompareDialogProps) {
  const titleId = useId();
  const cropId = useId();
  const [rows, setRows] = useState<SourceCompareRow[]>(() =>
    initialDraft.rows.map((row) => ({ ...row })),
  );
  const [burnLabels, setBurnLabels] = useState(initialDraft.burnLabels);
  const [tonemap, setTonemap] = useState(initialDraft.tonemap);
  const [interleave, setInterleave] = useState(initialDraft.interleave);
  const [crop, setCrop] = useState(initialDraft.crop);
  const [busy, setBusy] = useState(false);
  const [offsetBusy, setOffsetBusy] = useState<number | null>(null);
  const [offsetNotice, setOffsetNotice] = useState<{
    tone: "ok" | "warn" | "error";
    text: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const locked = busy || offsetBusy !== null;
  const busyRef = useRef(false);
  busyRef.current = locked;

  const addPaths = useCallback((paths: string[]) => {
    const videos = paths.filter(isSourceVideo);
    if (!videos.length) {
      setError("Choose or drop video files (mkv, mp4, m2ts, ts, mov, webm, m4v, avi).");
      return;
    }
    setRows((current) => {
      const known = new Set(current.map((row) => row.id));
      const next = [...current];
      for (const path of videos) {
        const row = makeSourceCompareRow(path);
        if (known.has(row.id)) continue;
        known.add(row.id);
        next.push(row);
      }
      return next.length === current.length ? current : next;
    });
    setError(null);
    setOffsetNotice(null);
  }, []);

  useEffect(() => {
    if (!IS_DESKTOP) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void (async () => {
      try {
        const handle = await getCurrentWebviewWindow().onDragDropEvent((event) => {
          if (event.payload.type === "enter" || event.payload.type === "over") {
            setDragOver(true);
          } else if (event.payload.type === "drop") {
            setDragOver(false);
            if (!busyRef.current) addPaths(event.payload.paths);
          } else if (event.payload.type === "leave") {
            setDragOver(false);
          }
        });
        if (cancelled) {
          void handle();
        } else {
          unlisten = handle;
        }
      } catch {
        // Drag-and-drop is a convenience; the file picker still works.
      }
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [addPaths]);

  const handlePick = async () => {
    if (!IS_DESKTOP || locked) return;
    try {
      const selected = await open({
        multiple: true,
        directory: false,
        filters: [{ name: "Video", extensions: SOURCE_VIDEO_EXTENSIONS }],
      });
      const paths = Array.isArray(selected) ? selected : typeof selected === "string" ? [selected] : [];
      if (paths.length) addPaths(paths);
    } catch (caught) {
      setError(errorText(caught, String(caught)));
    }
  };

  const updateRow = (id: string, patch: Partial<Pick<SourceCompareRow, "label" | "offset">>) => {
    setError(null);
    setOffsetNotice(null);
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const removeRow = (id: string) => {
    setError(null);
    setOffsetNotice(null);
    setRows((current) => current.filter((row) => row.id !== id));
  };

  const problem = sourceCompareProblem(rows, crop);
  const showProblem = rows.length >= 2 && problem !== null;

  const requestClose = () => {
    if (!locked) onClose();
  };

  const handleAutoOffset = async (index: number) => {
    const reference = rows[0];
    const target = rows[index];
    if (!reference || !target || locked) return;
    setOffsetBusy(index);
    setError(null);
    setOffsetNotice(null);
    try {
      const result = await findSourceOffset(python, ffms2Plugin, reference.path, target.path);
      if (result.offset === null) {
        setOffsetNotice({
          tone: "error",
          text: `${target.label.trim() || target.path}: ${result.message || "Could not determine the frame offset."}`,
        });
        return;
      }
      const offset = result.offset;
      const value = offset > 0 ? `+${offset}` : String(offset);
      setRows((current) =>
        current.map((row) => (row.id === target.id ? { ...row, offset: value } : row)),
      );
      const confidence = Number.isFinite(result.confidence) ? result.confidence : 0;
      const name = target.label.trim() || target.path;
      if (confidence >= 0.9) {
        setOffsetNotice({
          tone: "ok",
          text: `${name}: ${value} frames · confidence ${confidence.toFixed(3)}`,
        });
      } else {
        setOffsetNotice({
          tone: "warn",
          text: `${name}: suggested ${value} frames, but confidence is only ${confidence.toFixed(3)}. Check the frames in VSView before starting.`,
        });
      }
    } catch (caught) {
      setOffsetNotice({
        tone: "error",
        text: `${target.label.trim() || target.path}: ${errorText(caught, String(caught))}`,
      });
    } finally {
      setOffsetBusy(null);
    }
  };

  const clearDraft = () => {
    if (locked) return;
    setRows([]);
    setBurnLabels(true);
    setTonemap(true);
    setInterleave(false);
    setCrop("");
    setError(null);
    setOffsetNotice(null);
  };

  const handleCompare = async () => {
    const normalizedCrop = normalizeSourceCrop(crop);
    if (problem || !normalizedCrop) {
      setError(problem ?? "Check the crop.");
      return;
    }
    setBusy(true);
    setError(null);
    const draft: SourceCompareDraft = {
      rows: rows.map((row) => ({ ...row, label: row.label.trim() })),
      burnLabels,
      tonemap,
      interleave,
      crop: normalizedCrop,
    };
    try {
      const started = await startSourceCompare({
        toolsDir,
        python,
        files: rows.map((row) => ({
          path: row.path,
          label: row.label.trim(),
          offset: parseSourceOffset(row.offset) ?? 0,
        })),
        crop: normalizedCrop,
        burnLabels,
        tonemap,
        interleave,
      });
      onStarted(
        started,
        sourceCompareTitle(rows.map((row) => row.label)),
        draft,
      );
    } catch (caught) {
      setError(errorText(caught, String(caught)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal labelledBy={titleId} onClose={requestClose} className="sourcecompare-modal">
      <div className="mhead sc-head">
        <span className="sc-mark" aria-hidden="true">
          <Icon name="compare" size={16} />
        </span>
        <div className="sc-title">
          <h2 id={titleId}>Compare sources</h2>
          <p>Open two or more videos in VSView. Nothing is added to a film.</p>
        </div>
        <button
          className="x"
          type="button"
          aria-label="Close"
          onClick={requestClose}
          disabled={locked}
        >
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>

      <div className="mbody sc-body">
        <div className={`sc-picker${dragOver ? " over" : ""}`}>
          {rows.length === 0 ? (
            <button
              type="button"
              className="sc-empty"
              onClick={() => void handlePick()}
              disabled={locked}
            >
              <span className="sc-empty-icon" aria-hidden="true">
                <Icon name="plus" size={17} strokeWidth={2.2} />
              </span>
              <span className="sc-empty-copy">
                <span className="sc-empty-title">Choose videos or drop them here</span>
                <span className="sc-empty-meta">
                  Two or more files · the first file is the first tab
                </span>
              </span>
            </button>
          ) : (
            <>
              <div className="sc-list" role="group" aria-label="Videos to compare">
                {rows.map((row, index) => (
                  <div className="sc-row" key={row.id}>
                    <span className="sc-letter" aria-hidden="true">
                      {sourceLetter(index)}
                    </span>
                    <div className="sc-file">
                      <input
                        className="inp sc-label"
                        value={row.label}
                        onChange={(event) => updateRow(row.id, { label: event.target.value })}
                        aria-label={`Label for video ${index + 1}`}
                        title="Name shown on the VSView tab and burned into the image."
                        spellCheck={false}
                        disabled={locked}
                      />
                      <div className="sc-path" title={row.path}>
                        {row.path}
                      </div>
                    </div>
                    <div
                      className="sc-offset"
                      title="Frame offset: +N skips N extra frames at the start; -N prepends black frames."
                    >
                      <span>Offset</span>
                      <input
                        className="inp"
                        value={row.offset}
                        onChange={(event) => updateRow(row.id, { offset: event.target.value })}
                        placeholder="0"
                        inputMode="numeric"
                        aria-label={`Frame offset for video ${index + 1}`}
                        spellCheck={false}
                        disabled={locked}
                      />
                      {index === 0 ? (
                        <span className="sc-auto-ref">reference</span>
                      ) : (
                        <button
                          type="button"
                          className="sc-auto"
                          onClick={() => void handleAutoOffset(index)}
                          disabled={locked}
                          title={`Measure this file's offset against ${rows[0]?.label.trim() || "the first video"} using FFMS2`}
                        >
                          {offsetBusy === index ? "Finding…" : "Auto offset"}
                        </button>
                      )}
                    </div>
                    <button
                      className="sc-remove"
                      type="button"
                      aria-label={`Remove ${row.label.trim() || row.path}`}
                      title="Remove"
                      onClick={() => removeRow(row.id)}
                      disabled={locked}
                    >
                      <Icon name="close" size={13} strokeWidth={2} />
                    </button>
                  </div>
                ))}
              </div>
              <button
                className="sc-addmore"
                type="button"
                onClick={() => void handlePick()}
                disabled={locked}
              >
                <Icon name="plus" size={13} strokeWidth={2.2} />
                Add files
                <span>or drop more videos here</span>
              </button>
            </>
          )}
        </div>

        {rows.length > 1 ? (
          <p className="sc-offset-note">
            Frame offset: <b>+N</b> skips extra frames at the start, <b>-N</b> pads the start with
            black.
          </p>
        ) : null}
        {offsetBusy !== null ? (
          <div className="sc-offset-result is-busy" role="status">
            Finding frame offset using FFMS2…
          </div>
        ) : offsetNotice ? (
          <div className={`sc-offset-result is-${offsetNotice.tone}`} role="status">
            {offsetNotice.text}
          </div>
        ) : null}

        <div className="sc-options" role="group" aria-label="Viewer options">
          <label
            className="check"
            title="Draw the name, frame number and picture type on each frame."
          >
            <input
              type="checkbox"
              checked={burnLabels}
              onChange={(event) => {
                setBurnLabels(event.target.checked);
                setError(null);
              }}
              disabled={locked}
            />
            Name and frame on image
          </label>
          <label className="check" title="Show HDR sources as matched SDR previews. Turn off for raw HDR.">
            <input
              type="checkbox"
              checked={tonemap}
              onChange={(event) => {
                setTonemap(event.target.checked);
                setError(null);
              }}
              disabled={locked}
            />
            Tonemap HDR to SDR
          </label>
          <label
            className="check"
            title="Add a COMPARE tab that cycles one frame from each file per step."
          >
            <input
              type="checkbox"
              checked={interleave}
              onChange={(event) => {
                setInterleave(event.target.checked);
                setError(null);
              }}
              disabled={locked}
            />
            Interleaved COMPARE tab
          </label>
        </div>

        <details className="sc-advanced">
          <summary>More options</summary>
          <div className="sc-advanced-body">
            <Field label="Crop — top, bottom, left, right" htmlFor={cropId} className="sc-crop">
              <input
                id={cropId}
                className="inp"
                value={crop}
                onChange={(event) => {
                  setError(null);
                  setCrop(event.target.value);
                }}
                placeholder="0,0,0,0"
                spellCheck={false}
                disabled={locked}
              />
            </Field>
            <p>
              Pixel borders applied to uncropped files with the same aspect ratio. Already-cropped
              files are left alone. Leave empty for no crop.
            </p>
          </div>
        </details>

        {showProblem && !busy ? (
          <div className="sc-validation" role="alert">
            {problem}
          </div>
        ) : null}

        {error ? (
          <div className="sc-error" role="alert">
            <strong>Could not open this comparison</strong>
            <pre>{error}</pre>
          </div>
        ) : null}

        {busy ? (
          <div className="sc-working" role="status" aria-live="polite">
            <span className="sc-working-dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <div>
              <b>Starting the comparison…</b>
              <span>
                It will keep running in the status bar at the top. You can keep using enKode, open
                the log, or cancel it from there.
              </span>
            </div>
          </div>
        ) : null}

        <div className="mfoot sc-foot">
          {rows.length > 0 ? (
            <Button variant="ghost" onClick={clearDraft} disabled={locked} title="Start with an empty selection">
              Clear
            </Button>
          ) : null}
          <div className="spacer" />
          <Button variant="ghost" onClick={requestClose} disabled={locked}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={<Icon name="play" size={13} />}
            disabled={problem !== null || locked}
            title={problem ?? undefined}
            onClick={() => void handleCompare()}
          >
            {busy ? "Preparing…" : "Open in VSView"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
