import { useId, useState } from "react";
import type { Film } from "../data/types";
import type { CommandResult } from "../lib/bridge";
import { finalContents, preflightReport, type PreflightMode } from "../lib/preflight";
import { formatSize } from "../lib/units";
import { Button } from "./Button";
import { FinalContents } from "./FinalContents";
import { Icon } from "./Icon";
import { Modal } from "./Modal";
import { TagFields } from "./tags/TagFields";
import { errorText } from "../lib/errors";
import { useTagDraft } from "../lib/useTagDraft";

export type MuxPreflightMode = PreflightMode;

interface MuxPreflightDialogProps {
  mode: MuxPreflightMode;
  /** The video is encoded: only audio and mux are left. */
  resume?: boolean;
  film: Film;
  check: CommandResult | null;
  diskFree: number | null;
  loading: boolean;
  error?: string;
  tmdbApiKey: string;
  tvdbApiKey: string;
  /** Rejects with the reason when the IDs cannot be saved. */
  onSaveTags: (film: Film, pairs: string[]) => Promise<void>;
  onConfirm: () => void;
  onCancel: () => void;
}

const TEXT: Record<MuxPreflightMode | "resume", { title: string; confirm: string; what: string }> = {
  mux: { title: "Run mux?", confirm: "Run mux", what: "Writes the final MKV." },
  encode: {
    title: "Start encode?",
    confirm: "Start encode",
    what: "Encodes the video, then converts audio and writes the final MKV.",
  },
  resume: {
    title: "Continue with audio and mux?",
    confirm: "Continue",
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
  film,
  check,
  diskFree,
  loading,
  error,
  tmdbApiKey,
  tvdbApiKey,
  onSaveTags,
  onConfirm,
  onCancel,
}: MuxPreflightDialogProps) {
  const tags = useTagDraft(film);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  // The Mux page has its own editor; an encode is the last moment before hours of work.
  const asksTags = mode !== "mux" && mode !== "queueMux";
  const titleId = useId();
  const { title, confirm, what } = TEXT[mode === "encode" && resume ? "resume" : mode];
  const report = preflightReport(film, mode, loading ? null : check);
  const problems = error ? [`The film check could not run: ${error}`, ...report.problems] : report.problems;
  const warnings = asksTags ? report.warnings.filter((text) => !/^no IMDb\/TMDb tags/i.test(text)) : report.warnings;
  const contents = finalContents(film).filter((row) => !asksTags || row.label !== "IDs");
  const start = async () => {
    if (asksTags && tags.pairs.length) {
      setSaving(true);
      setSaveError(null);
      try {
        await onSaveTags(film, tags.pairs);
      } catch (caught) {
        setSaveError(errorText(caught));
        setSaving(false);
        return;
      }
    }
    onConfirm();
  };
  return (
    <Modal labelledBy={titleId} onClose={onCancel} className="preflight">
      <div className="mhead">
        <h2 id={titleId}>{title}</h2>
        <button className="x" type="button" aria-label="Close" onClick={onCancel}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <p className="preflightwhat">{what}</p>
        <FinalContents
          rows={[
            { label: "Film", value: film.release ?? film.title },
            ...contents,
            { label: "Free space", value: loading ? "checking" : diskFree === null ? "unknown" : formatSize(diskFree / 1024 ** 2) },
          ]}
        />
        {asksTags ? (
          <section className="preflighttags" aria-label="IDs for the tags">
            <h3>Are these the right IDs?</h3>
            <TagFields
              film={film}
              idPrefix="preflight"
              value={tags.value}
              selection={tags.selection}
              apiKey={tmdbApiKey}
              tvdbApiKey={tvdbApiKey}
              disabled={saving}
              applyLabel="Use these IDs"
              onChange={tags.setValue}
              onPick={tags.pick}
            />
            {tags.missing ? (
              <div className="video-warning">Without IMDb and TMDb the final MKV gets no tags. You can also add them later.</div>
            ) : null}
            {saveError ? (
              <div className="video-error" role="alert">
                The IDs were not saved: {saveError}
              </div>
            ) : null}
          </section>
        ) : null}
        <div className="preflightstate" role="status">
          {loading ? (
            <span className="note">Checking the film…</span>
          ) : problems.length || warnings.length ? (
            <>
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
            </>
          ) : (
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
          <Button variant="primary" disabled={loading || saving || problems.length > 0 || (asksTags && tags.invalid)} onClick={() => void start()}>
            {saving ? "Saving IDs…" : confirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
