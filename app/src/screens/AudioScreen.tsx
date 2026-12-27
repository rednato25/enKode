import { useCallback, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import type { Film } from "../data/types";
import { AudioRow } from "../components/audio/AudioRow";
import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import { JobLogBar, type JobLogView } from "../components/JobLogBar";
import { AUDIO_SOURCE_EXTENSIONS } from "../lib/audioFiles";
import { audioDraft, checkAudioDraft, extraDubs, suggestedName, type AudioDraft } from "../lib/audioForm";
import { IS_DESKTOP } from "../lib/bridge";
import { useEditorRegistration } from "../lib/editorGuard";
import { errorText } from "../lib/errors";
import { useRebasedDraft } from "../lib/rebaseDraft";

interface AudioScreenProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  jobLog?: JobLogView;
  onSave: (pairs: string[]) => Promise<boolean>;
  /** Add every audio track of another version or cut; the engine saves them at once. */
  onAddAudio: (files: string[]) => Promise<boolean>;
  onRunAudio: () => void;
  onOpenShimLog?: (relativePath: string) => void;
}

function AudioForm({ film, busy, blockedReason, jobLog, onSave, onAddAudio, onRunAudio, onOpenShimLog }: AudioScreenProps) {
  const tracks = film.audio ?? [];
  const { draft: drafts, setDraft, discard } = useRebasedDraft(tracks.map(audioDraft));
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState("");

  const change = useCallback(
    (index: number, patch: Partial<AudioDraft>) =>
      setDraft((current) =>
        current.map((draft, position) => (position === index ? { ...draft, ...patch } : draft)),
      ),
    [setDraft],
  );
  const toggle = useCallback((index: number) => {
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  }, []);

  const checks = tracks.map((track, index) => checkAudioDraft(track, drafts[index]));
  const dubs = extraDubs(drafts);
  const pairs = checks.flatMap((check) => check.pairs);
  const hasErrors = checks.some((check) => check.errors.length > 0);
  const locked = busy || saving || adding;
  const dirty = pairs.length > 0;
  const canSave = !locked && dirty && !hasErrors;
  const save = async () => {
    setSaving(true);
    try {
      return await onSave(pairs);
    } finally {
      setSaving(false);
    }
  };
  const removeTrack = async (index: number) => {
    if (locked || dirty) return;
    setSaving(true);
    try {
      await onSave([`audio.${index}.remove=true`]);
    } finally {
      setSaving(false);
    }
  };
  useEditorRegistration({ dirty, canSave, label: "Audio", save, discard });

  const addAudio = async () => {
    if (locked || dirty || !IS_DESKTOP) return;
    setAddError("");
    setAdding(true);
    try {
      const selected = await openFileDialog({
        multiple: true,
        directory: false,
        filters: [{ name: "Video or audio", extensions: AUDIO_SOURCE_EXTENSIONS }],
      });
      const files = Array.isArray(selected) ? selected : typeof selected === "string" ? [selected] : [];
      if (files.length) await onAddAudio(files);
    } catch (caught) {
      setAddError(errorText(caught, String(caught)));
    } finally {
      setAdding(false);
    }
  };

  const needed = film.audioNeeded ?? 0;
  const done = film.audioDone ?? 0;
  const allDone = needed > 0 && done >= needed;
  return (
    <div className="audiobody">
      <div className="audiohead">
        <div>
          <div className="audiotitle">Audio</div>
          <div className="audiosub">
            {needed === 0
              ? "No track needs converting."
              : allDone
                ? `All ${needed} converted.`
                : `${done} of ${needed} converted.`}
          </div>
          <JobLogBar jobLog={jobLog} />
        </div>
        <div className="audioactions">
          <Button
            variant="ghost"
            disabled={locked || dirty}
            title={
              dirty
                ? "Save or discard the audio changes first."
                : "Add every audio track of another version or cut. Set the ones you do not need to Leave out."
            }
            onClick={() => void addAudio()}
          >
            {adding ? "Adding…" : "Add audio…"}
          </Button>
          <Button
            variant="ghost"
            disabled={locked}
            title="Fill in the track names from the source titles. Nothing is saved yet."
            onClick={() =>
              setDraft((current) =>
                current.map((draft, index) => ({
                  ...draft,
                  mkvName:
                    tracks[index].commentary && draft.mkvName.trim() ? draft.mkvName : suggestedName(tracks[index]),
                })),
              )
            }
          >
            Suggest names
          </Button>
          <Button variant="ghost" disabled={locked || !dirty} onClick={discard}>
            Discard
          </Button>
          <Button
            variant={dirty ? "primary" : "default"}
            disabled={!canSave}
            title={hasErrors ? "Fix the marked tracks first." : "Save (Ctrl+S)"}
            onClick={() => void save()}
          >
            {saving ? "Saving…" : "Save"}
          </Button>
          <Button
            variant={dirty || allDone ? "default" : "primary"}
            disabled={locked || Boolean(blockedReason) || dirty}
            title={dirty ? "Save the changes first." : (blockedReason ?? "film audio")}
            onClick={onRunAudio}
          >
            Run audio
          </Button>
        </div>
      </div>

      {addError ? (
        <div className="video-error audioadderror" role="alert">
          {addError}
        </div>
      ) : null}

      {dubs.length ? (
        <div className="dbanner audiodubs" role="status">
          <span>
            Extra dub: {dubs.map((index) => `${drafts[index].lang} (track ${tracks[index].track + 1})`).join(", ")}
            <small>Usually only the original language, one English dub and commentaries are kept.</small>
          </span>
          <Button
            size="sm"
            disabled={locked}
            onClick={() =>
              setDraft((current) =>
                current.map((draft, index) => (dubs.includes(index) ? { ...draft, engine: "skip", fmt: "" } : draft)),
              )
            }
          >
            {dubs.length === 1 ? "Leave it out" : "Leave them out"}
          </Button>
        </div>
      ) : null}

      <fieldset className="audioform" disabled={locked}>
        <table className="audiotable" aria-label="Audio tracks">
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Number</span>
              </th>
              <th scope="col">Source</th>
              <th scope="col">Output</th>
              <th scope="col">kb/s</th>
              <th scope="col">Track name</th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Details</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {tracks.map((track, index) => (
              <AudioRow
                key={track.index}
                track={track}
                tier={film.tier}
                draft={drafts[index]}
                errors={checks[index].errors.join(" ")}
                notes={checks[index].notes.join(" ")}
                open={open.has(track.index)}
                onToggle={toggle}
                onChange={change}
                onRemove={track.addedFrom ? (index) => void removeTrack(index) : undefined}
                removeDisabled={locked || dirty}
                onOpenShimLog={onOpenShimLog}
              />
            ))}
          </tbody>
        </table>
      </fieldset>
    </div>
  );
}

export function AudioScreen(props: AudioScreenProps) {
  if (!props.film.audio?.length) {
    return <EmptyState icon="info" title="No audio tracks" description="The source file of this film has no audio." />;
  }
  return <AudioForm {...props} />;
}
