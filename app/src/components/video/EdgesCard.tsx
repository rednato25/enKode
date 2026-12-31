import { useState } from "react";
import { readActionLog } from "../../lib/bridge";
import { handWritten, lostLines } from "../../lib/dirtyLines";
import { joinPath } from "../../lib/platform";
import { edgeLines, type EdgeRangeDraft } from "../../lib/videoForm";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import type { CheckedVideoCardProps } from "./types";

interface EdgesCardProps extends CheckedVideoCardProps {
  dirty: boolean;
  onRunEdges: () => void;
  onClearEdges: () => void;
  onViewEdges: () => void;
}

export function EdgesCard({
  film,
  draft,
  setDraft,
  blockedReason,
  previewReason,
  dirty,
  onRunEdges,
  onClearEdges,
  onViewEdges,
}: EdgesCardProps) {
  /** An action that would lose the user's own fixes, and what they are. */
  const [asking, setAsking] = useState<{ action: "clear" | "detect"; lost: string } | null>(null);
  const lines = edgeLines(draft.edges).length;
  const ranges = draft.edgeRanges;
  /** An empty box says nothing; it opens when there is something to write. */
  const [writing, setWriting] = useState(false);
  const setRanges = (next: EdgeRangeDraft[]) => setDraft((current) => ({ ...current, edgeRanges: next }));
  // A changed part is the user's own: Detect keeps it.
  const change = (index: number, patch: Partial<EdgeRangeDraft>) =>
    setRanges(ranges.map((range, at) => (at === index ? { ...range, ...patch, auto: false } : range)));
  /** These read film.json, so unsaved values would be ignored. */
  const unsaved = dirty ? "Save the changes first." : undefined;
  const reason = unsaved ?? blockedReason;
  const viewReason = unsaved ?? previewReason;

  const run = { clear: onClearEdges, detect: onRunEdges };
  const ask = async (action: "clear" | "detect") => {
    const config = film.videoConfig;
    const report = film.path ? await readActionLog(joinPath(film.path, "edges.txt")).catch(() => null) : null;
    const lost = config ? lostLines(handWritten(config, report), action) : null;
    if (lost) setAsking({ action, lost });
    else run[action]();
  };

  return (
    <section className="card videocard" id="video-edges">
      <div className="edgeshead">
        <h2>Dirty lines</h2>
        <span className="videonote">
          {[lines && `${lines} ${lines === 1 ? "fix" : "fixes"}`, ranges.length && `${ranges.length} ${ranges.length === 1 ? "part" : "parts"}`]
            .filter(Boolean)
            .join(", ") || "none"}
        </span>
      </div>
      {lines || writing ? (
      <textarea
        id="video-edges-text"
        className="inp codearea"
        rows={Math.min(8, Math.max(2, draft.edges.split("\n").length))}
        value={draft.edges}
        onChange={(event) => setDraft((current) => ({ ...current, edges: event.target.value }))}
        placeholder="Whole film. Detect fills this in, one fix per line."
        spellCheck={false}
        aria-label="Dirty line fixes, one per line"
      />
      ) : null}
      {ranges.map((range, index) => (
        // The rows have no identity but their place.
        <div className="edgerange" key={index} role="group" aria-label={`Part ${index + 1}`}>
          <div className="edgerangehead">
            <span>Frames</span>
            <input className="inp" inputMode="numeric" aria-label="First frame" value={range.from} onChange={(event) => change(index, { from: event.target.value })} />
            <span>to</span>
            <input className="inp" inputMode="numeric" aria-label="Last frame" value={range.to} onChange={(event) => change(index, { to: event.target.value })} />
            <span className="videonote">{range.auto ? "detected" : "yours"}</span>
            <Button size="sm" variant="ghost" aria-label={`Remove part ${index + 1}`} onClick={() => setRanges(ranges.filter((_, at) => at !== index))}>
              Remove
            </Button>
          </div>
          <textarea
            className="inp codearea"
            rows={Math.min(8, Math.max(2, range.lines.split("\n").length))}
            value={range.lines}
            onChange={(event) => change(index, { lines: event.target.value })}
            placeholder="Used on these frames instead of the fixes above"
            spellCheck={false}
            aria-label={`Fixes of part ${index + 1}, one per line`}
          />
        </div>
      ))}
      <div className="edgesactions">
        <Button
          size="sm"
          disabled={Boolean(reason)}
          title={reason ?? "Measure the whole film, and repair each part that needs it (film edges)."}
          onClick={() => void ask("detect")}
        >
          Detect
        </Button>
        <Button
          size="sm"
          disabled={Boolean(viewReason) || !(lines + ranges.length)}
          title={viewReason ?? "Compare with and without the fixes in VSView (film edges --view)."}
          onClick={onViewEdges}
        >
          View before/after
        </Button>
        <Button
          size="sm"
          title="A fix for some frames only. The numbers are those VSView shows."
          onClick={() => setRanges([...ranges, { from: "", to: "", lines: draft.edges, auto: false }])}
        >
          Add part…
        </Button>
        {lines || writing ? null : (
          <Button size="sm" variant="ghost" title="Your own fixes for the whole film, one per line." onClick={() => setWriting(true)}>
            Write by hand
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={Boolean(reason) || !(lines + ranges.length)}
          title={reason ?? "Remove every fix (film edges --clear)."}
          onClick={() => void ask("clear")}
        >
          Clear
        </Button>
      </div>
      {asking ? (
        <ConfirmDialog
          title={asking.action === "clear" ? "Clear all dirty lines?" : "Detect dirty lines again?"}
          description={
            asking.action === "clear"
              ? `This removes ${asking.lost} that you wrote. They cannot be brought back.`
              : `The result replaces ${asking.lost} that you wrote. They cannot be brought back. Parts marked "yours" stay.`
          }
          confirmLabel={asking.action === "clear" ? "Clear" : "Detect and replace"}
          danger
          onConfirm={() => {
            setAsking(null);
            run[asking.action]();
          }}
          onClose={() => setAsking(null)}
        />
      ) : null}
    </section>
  );
}
