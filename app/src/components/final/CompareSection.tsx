import { useEffect, useRef, useState } from "react";
import type { Film } from "../../data/types";
import {
  compareEditorDraft,
  compareExtraSummary,
  compareHistoryTime,
  compareScriptKey,
  parseExtraLines,
  type CompareEditorDraft,
  type UpdateCompare,
} from "../../lib/compareUpdate";
import { openExternal } from "../../lib/openExternal";
import type { BridgeSettings } from "../../lib/settings";
import type { FinalActionKey, FinalRunOptions } from "../../screens/FinalScreen";
import { Button } from "../Button";
import { CompareFiles } from "./CompareFiles";
import { CopyFrames } from "./CopyFrames";

interface CompareSectionProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  compareRunning: boolean;
  onRun: (action: FinalActionKey, options?: FinalRunOptions) => void;
  onUpdateCompare?: UpdateCompare;
  /** The engine can measure where the other files lie. */
  canAlign?: boolean;
  /** Set when the engine can pick frames for VSView. */
  framePaths?: Pick<BridgeSettings, "python" | "filmPy">;
  onPreviewDeinterlace?: () => void;
}

const LAYER_TEXT =
  "The baked source needs the enhancement layer. Compare in VSView reads it from the source once, which takes about 10 minutes for a UHD disc; it is kept for later.";

const updatedText = (missing: string[] = []) =>
  `The script is updated. Press Ctrl+R in VSView.${missing.length ? ` Not there any more: ${missing.map((path) => path.split(/[\\/]/).pop()).join(", ")}.` : ""}`;

/** Extra files typed but not compared yet, so a tab change does not lose them. */
const drafts = new Map<string, CompareEditorDraft>();

export function resetCompareDrafts(): void {
  drafts.clear();
}

export function CompareSection({
  film,
  busy,
  blockedReason,
  compareRunning,
  onRun,
  onUpdateCompare,
  canAlign = false,
  framePaths,
  onPreviewDeinterlace,
}: CompareSectionProps) {
  const [draft, setDraft] = useState(() => drafts.get(film.id) ?? compareEditorDraft(film.compare));
  const { extrasText, baked } = draft;
  const change = (patch: Partial<CompareEditorDraft>) => {
    const next = { ...draft, ...patch };
    drafts.set(film.id, next);
    setDraft(next);
  };
  // A film that was compared before has a script, and VSView may still show it: every change goes there, also after
  // another tab was open or the app was started again.
  const [liveCompare, setLiveCompare] = useState(Boolean(film.compare));
  /** What compare.vpy was written with. */
  const [generatedScriptKey, setGeneratedScriptKey] = useState<string | null>(() => {
    const saved = film.compare ? compareEditorDraft(film.compare) : null;
    return saved && compareScriptKey(parseExtraLines(saved.extrasText), saved.baked);
  });
  const [scriptState, setScriptState] = useState<{
    status: "armed" | "waiting" | "updating" | "updated" | "error";
    message: string;
  } | null>(null);
  const [aligning, setAligning] = useState(false);
  /** By path: why a file could not be aligned, or what to know about it. */
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [retryTick, setRetryTick] = useState(0);
  const updateInFlight = useRef(false);
  const needsLayer = baked && !film.layerReady;
  const extras = parseExtraLines(extrasText);
  const history = film.compareHistory ?? [];
  const links = film.slowPicsLinks ?? [];
  const scriptKey = compareScriptKey(extras, baked);
  const latestScriptKey = useRef(scriptKey);
  latestScriptKey.current = scriptKey;
  const testsOnly = !film.hasFinal && (film.testFiles ?? []).some((file) => file.toLowerCase() === "compare_files.vpy");
  const reason = compareRunning
    ? "A comparison is already opening."
    : scriptState?.status === "updating"
      ? "The script is being written. Wait a moment."
    : busy
      ? "Wait for this film's running job to finish."
      : !film.hasFinal && !testsOnly
        ? "Available once the final MKV or a test exists."
        : null;
  const deinterlacer = film.videoConfig?.deinterlace?.method.toUpperCase();
  const source = film.sourceInfo;
  const output = film.videoConfig;
  const crop = output?.crop ?? [0, 0, 0, 0];
  const activeW = (source?.width ?? 0) - (crop[0] ?? 0) - (crop[1] ?? 0);
  const activeH = (source?.height ?? 0) - (crop[2] ?? 0) - (crop[3] ?? 0);
  const canReupscale = Boolean(
    film.hasFinal && source && output && activeW > 0 && activeH > 0
    && (activeW > output.width || activeH > output.height),
  );

  // After the first open, every edit rewrites compare.vpy for VSView's Ctrl+R.
  useEffect(() => {
    if (!liveCompare || !film.hasFinal || !onUpdateCompare) return;
    if (generatedScriptKey === scriptKey) return;
    if (aligning) return;
    if (needsLayer) {
      // Minutes of reading are never started by a tick; the button does it, once.
      setScriptState({ status: "armed", message: LAYER_TEXT });
      return;
    }
    if (compareRunning || busy) {
      setScriptState({
        status: "waiting",
        message: compareRunning ? "Waiting for the comparison to open…" : "Waiting for this film's job to finish…",
      });
      return;
    }
    if (updateInFlight.current) return;
    const timer = window.setTimeout(() => {
      updateInFlight.current = true;
      setScriptState({ status: "updating", message: "Updating compare.vpy…" });
      const updatingKey = scriptKey;
      void onUpdateCompare(extras, baked).then((result) => {
        updateInFlight.current = false;
        if (result.ok) {
          setGeneratedScriptKey(updatingKey);
          setScriptState({ status: "updated", message: updatedText(result.missing) });
        } else {
          setScriptState({ status: "error", message: result.error ?? "Could not update compare.vpy." });
          // An edit made while this update was running still needs a retry.
          if (latestScriptKey.current !== updatingKey) setRetryTick((value) => value + 1);
        }
      });
    }, 650);
    return () => window.clearTimeout(timer);
  }, [liveCompare, film.hasFinal, onUpdateCompare, generatedScriptKey, scriptKey, compareRunning, busy, retryTick, aligning, needsLayer]);

  const align = () => {
    if (!onUpdateCompare || updateInFlight.current) return;
    updateInFlight.current = true;
    setAligning(true);
    setScriptState({ status: "updating", message: "Looking for the same pictures in every file. This can take a few minutes the first time." });
    void onUpdateCompare(extras, baked, true).then((result) => {
      updateInFlight.current = false;
      setAligning(false);
      if (!result.ok || !result.aligned?.length) {
        setScriptState({ status: "error", message: result.error ?? "The files could not be aligned." });
        return;
      }
      const lines = result.aligned.map((file) => file.line);
      change({ extrasText: lines.join("\n") });
      setLiveCompare(true);
      setGeneratedScriptKey(compareScriptKey(lines, baked));
      setProblems(Object.fromEntries(
          result.aligned
            .filter((file) => file.problem || file.remark)
            .map((file) => [file.line.split("|")[0], file.problem ? `Not aligned: ${file.problem}` : `${file.remark![0].toUpperCase()}${file.remark!.slice(1)}`]),
        ));
      const failed = result.aligned.filter((file) => file.problem).length;
      setScriptState({
        status: "updated",
        message: `${failed ? `${lines.length - failed} of ${lines.length} files are aligned.` : "All files are aligned."} Press Ctrl+R in VSView, or open it.`,
      });
    });
  };

  const start = () => {
    if (film.hasFinal) {
      setLiveCompare(true);
      setGeneratedScriptKey(scriptKey);
      setScriptState({ status: "armed", message: needsLayer ? LAYER_TEXT : "What you change here is in VSView after Ctrl+R there." });
    }
    onRun("compare", { extras, baked });
  };

  return (
    <>
      <div className="cmpstart">
        <Button
          disabled={reason !== null}
          title={reason ?? (blockedReason ? "film compare: opens VSView, also while another job runs" : "film compare: opens VSView")}
          onClick={start}
        >
          Compare in VSView
        </Button>
        {framePaths && film.hasFinal && film.compare ? <CopyFrames film={film} paths={framePaths} disabled={reason ?? undefined} /> : null}
        {canReupscale ? (
          <Button
            variant="ghost"
            disabled={reason !== null}
            title={reason ?? "Compare the source with this encode upscaled back to source resolution. Upload the page from VSView; the link is saved as a proof."}
            onClick={() => onRun("compare", { reupscaled: true })}
          >
            Resolution proof
          </Button>
        ) : null}
        {deinterlacer && onPreviewDeinterlace ? (
          <Button
            variant="ghost"
            disabled={reason !== null}
            title={reason ?? `Open VSView with the source as it is, the source with ${deinterlacer}${film.hasFinal ? ", and the encode" : ""}. Nothing is encoded: pick frames and upload them.`}
            onClick={onPreviewDeinterlace}
          >
            {deinterlacer} proof
          </Button>
        ) : null}
        <span className="dhint">
          {testsOnly
            ? "Compares the source with the tests."
            : extras.length || baked
              ? `Source${baked ? ", baked source" : ""} and encode with ${extras.length} extra ${extras.length === 1 ? "file" : "files"}.`
              : "Source and encode."}
        </span>
        {film.isP7Fel ? (
          <label className="check" title="film compare --baked">
            <input type="checkbox" checked={baked} disabled={busy || !film.hasFinal} onChange={(event) => change({ baked: event.target.checked })} />
            Add the source with the enhancement layer baked in
          </label>
        ) : null}
        {liveCompare && scriptState ? (
          <span className={`finalupdatestatus ${scriptState.status}`} data-status={scriptState.status} role={scriptState.status === "error" ? "alert" : "status"}>
            {scriptState.message}
            {scriptState.status === "error" ? (
              <button type="button" className="linkbtn" onClick={() => setRetryTick((value) => value + 1)}>
                Retry update
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      <CompareFiles
        text={extrasText}
        problems={problems}
        disabled={aligning}
        onChange={(text) => change({ extrasText: text })}
        align={
          canAlign && onUpdateCompare && film.hasFinal && extras.length ? (
            <Button
              size="sm"
              disabled={reason !== null || aligning}
              title={reason ?? "Finds the frame offset and the position of every file from its pictures. What you set by hand is the starting point."}
              onClick={align}
            >
              {aligning ? "Aligning…" : "Align automatically"}
            </Button>
          ) : null
        }
      />
      <div className="cmpbelow">
        <div>
          <h3>slow.pics</h3>
          {links.length ? (
            <ul className="cmplinks">
              {links.map((url) => (
                <li key={url}>
                  <button type="button" className="linkbtn mono" title={url} onClick={() => void openExternal(url)}>
                    {url.replace(/^https?:\/\//, "")}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dhint">Upload from VSView. The link is saved here and in the description on its own.</p>
          )}
        </div>
        {history.length ? (
          <details>
            <summary>Files compared before ({history.length})</summary>
            <ol className="cmphistory">
              {history.map((entry, index) => (
                <li key={`${entry.at ?? "saved"}-${index}`}>
                  <span title={entry.extra.join("\n")}>
                    {[...(entry.baked ? ["baked source"] : []), ...entry.extra.map(compareExtraSummary)].join(", ")}
                  </span>
                  {entry.at ? <time dateTime={entry.at}>{compareHistoryTime(entry.at)}</time> : null}
                  <button type="button" className="linkbtn" title="Load these files into the list above" onClick={() => change(compareEditorDraft(entry))}>
                    Use
                  </button>
                </li>
              ))}
            </ol>
          </details>
        ) : null}
      </div>
    </>
  );
}
