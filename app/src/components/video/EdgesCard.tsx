import { edgeLines } from "../../lib/videoForm";
import { Button } from "../Button";
import type { CheckedVideoCardProps } from "./types";

interface EdgesCardProps extends CheckedVideoCardProps {
  dirty: boolean;
  onRunEdges: () => void;
  onClearEdges: () => void;
  onViewEdges: () => void;
}

export function EdgesCard({
  draft,
  setDraft,
  blockedReason,
  dirty,
  onRunEdges,
  onClearEdges,
  onViewEdges,
}: EdgesCardProps) {
  const lines = edgeLines(draft.edges).length;
  /** These read film.json, so unsaved values would be ignored. */
  const reason = dirty ? "Save the changes first." : blockedReason;
  return (
    <section className="card videocard" id="video-edges">
      <div className="edgeshead">
        <h2>Dirty lines</h2>
        <span className="videonote">{lines === 0 ? "none" : lines === 1 ? "1 fix" : `${lines} fixes`}</span>
      </div>
      <textarea
        id="video-edges-text"
        className="inp codearea"
        rows={Math.min(8, Math.max(2, draft.edges.split("\n").length))}
        value={draft.edges}
        onChange={(event) => setDraft((current) => ({ ...current, edges: event.target.value }))}
        placeholder="Detect fills this in. One fix per line."
        spellCheck={false}
        aria-label="Dirty line fixes, one per line"
      />
      <div className="edgesactions">
        <Button size="sm" disabled={Boolean(reason)} title={reason ?? "film edges"} onClick={onRunEdges}>
          Detect
        </Button>
        <Button
          size="sm"
          disabled={Boolean(reason) || !lines}
          title={reason ?? "Compare with and without the fixes in VSView (film edges --view)."}
          onClick={onViewEdges}
        >
          View before/after
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={Boolean(reason) || !lines}
          title={reason ?? "Remove every fix (film edges --clear)."}
          onClick={onClearEdges}
        >
          Clear
        </Button>
      </div>
    </section>
  );
}
