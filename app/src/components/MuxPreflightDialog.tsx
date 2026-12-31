import { useId } from "react";
import type { Film } from "../data/types";
import type { CommandResult } from "../lib/bridge";
import { finalContents, overwritesVideo, preflightReport, type PreflightMode } from "../lib/preflight";
import { formatSize } from "../lib/units";
import { Button } from "./Button";
import { FinalContents } from "./FinalContents";
import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { IdsLine, idsState } from "./tags/IdsLine";

export type MuxPreflightMode = PreflightMode;

interface MuxPreflightDialogProps {
  mode: MuxPreflightMode;
  /** The video is encoded: only audio and mux are left. */
  resume?: boolean;
  /** The encode stops before audio and mux. */
  noMux?: boolean;
  film: Film;
  check: CommandResult | null;
  diskFree: number | null;
  loading: boolean;
  error?: string;
  /** Leaves this check and opens the IDs of the film on Mux. */
  onChangeIds: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

const TEXT: Record<MuxPreflightMode | "resume" | "again", { title: string; confirm: string; what: string }> = {
  mux: { title: "Run mux?", confirm: "Run mux", what: "Writes the final MKV." },
  encode: {
    title: "Start encode?",
    confirm: "Start encode",
    what: "Encodes the video, then converts audio and writes the final MKV.",
  },
  again: {
    title: "Encode again?",
    confirm: "Encode again",
    what: "Encodes the video from the start, then converts audio and writes the final MKV.",
  },
  resume: {
    title: "Resume audio + mux?",
    confirm: "Resume",
    what: "Keeps the encoded video, converts audio and writes the final MKV.",
  },
  queueMux: {
    title: "Queue the mux?",
    confirm: "Add to queue",
    what: "When its turn comes: converts missing audio and writes the final MKV. The video is not encoded again.",
  },
  queue: {
    title: "Add to queue?",
    confirm: "Add to queue",
    what: "When its turn comes: encode, audio, mux. A stopped queue starts; a paused one stays paused.",
  },
};

export function MuxPreflightDialog({
  mode,
  resume = false,
  noMux = false,
  film,
  check,
  diskFree,
  loading,
  error,
  onChangeIds,
  onConfirm,
  onCancel,
}: MuxPreflightDialogProps) {
  const titleId = useId();
  const scope = { resume, noMux };
  const { title, confirm, what } = TEXT[resume ? "resume" : overwritesVideo(film, mode, scope) ? "again" : mode];
  const report = preflightReport(film, mode, loading ? null : check, scope);
  const problems = error ? [`The film check could not run: ${error}`, ...report.problems] : report.problems;
  // The IDs have their own line.
  const warnings = report.warnings.filter((text) => !/^no IMDb\/TMDb tags/i.test(text));
  const keepsVideo = resume || mode === "mux" || mode === "queueMux";
  const contents = finalContents(film, keepsVideo).filter((row) => row.label !== "IDs" && (!noMux || row.label === "Video"));
  const missingIds = !noMux && Boolean(idsState(film).missing);
  return (
    <Modal labelledBy={titleId} onClose={onCancel} className="preflight">
      <div className="mhead">
        <h2 id={titleId}>{title}</h2>
        <button className="x" type="button" aria-label="Close" onClick={onCancel}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <p className="preflightwhat">
          {noMux ? "Encodes the video and stops. Audio and mux stay for you to run." : what}
        </p>
        <FinalContents
          rows={[
            { label: "Film", value: film.release ?? film.title },
            ...contents,
            { label: "Free space", value: loading ? "checking" : diskFree === null ? "unknown" : formatSize(diskFree / 1024 ** 2) },
          ]}
        />
        {noMux ? null : <IdsLine film={film} onChange={onChangeIds} />}
        <div className="preflightstate" role="status">
          {problems.map((problem) => (
            <div className="video-error" key={problem}>
              {problem}
            </div>
          ))}
          {warnings.map((warning) => (
            <div className="video-warning" key={warning}>
              {warning}
            </div>
          ))}
          {loading ? (
            <span className="note">Checking the film… It starts by itself when nothing needs a look.</span>
          ) : problems.length || warnings.length ? null : (
            <span className="preflightok">
              <Icon name="check" size={13} strokeWidth={2.4} />
              The film check found nothing.
            </span>
          )}
        </div>
        <div className="mfoot">
          <div className="spacer" />
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant={missingIds ? "default" : "primary"} disabled={loading || problems.length > 0} onClick={onConfirm}>
            {missingIds ? `${confirm} without IDs` : confirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
