import { useCallback, useEffect, useRef, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import type { Film } from "../data/types";
import { AudioRow } from "../components/audio/AudioRow";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmptyState } from "../components/EmptyState";
import { JobLogBar, type JobLogView } from "../components/JobLogBar";
import { useBlockDrag } from "../components/subtitles/useBlockDrag";
import { AUDIO_SOURCE_EXTENSIONS } from "../lib/audioFiles";
import { checkAudioDraft, extraDubs, suggestedName, useAudioForm, type AudioDraft } from "../lib/audioForm";
import { IS_DESKTOP } from "../lib/bridge";
import { useEditorRegistration } from "../lib/editorGuard";
import { errorText } from "../lib/errors";
import { dropRows, shiftRows } from "../lib/subtitles";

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
  const { form, setForm, version, discard, changedOrder } = useAudioForm(tracks);
  const { drafts, order } = form;
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  /** An added track with a converted file, waiting for the confirmation. */
  const [removing, setRemoving] = useState<number | null>(null);
  const [addError, setAddError] = useState("");

  const change = useCallback(
    (index: number, patch: Partial<AudioDraft>) =>
      setForm((current) => ({
        ...current,
        drafts: current.drafts.map((draft, position) => (position === index ? { ...draft, ...patch } : draft)),
      })),
    [setForm],
  );
  useEffect(() => {
    setOpen(new Set());
    setRemoving(null);
  }, [version]);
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
  if (changedOrder) pairs.push(changedOrder);
  const hasErrors = checks.some((check) => check.errors.length > 0);
  const locked = busy || saving || adding;
  const dirty = pairs.length > 0;
  const canSave = !locked && dirty && !hasErrors;
  const reorder = (next: (current: number[]) => number[]) =>
    setForm((current) => ({ ...current, order: next(current.order) }));
  const drag = useBlockDrag({
    bodyRef,
    enabled: tracks.length > 1 && !locked,
    blockOf: (index) => [index],
    onStart: () => {},
    onDrop: (dragged, target) => reorder((current) => dropRows(current, dragged, target)),
  });
  const moveTrack = (index: number, delta: -1 | 1) => {
    if (locked || tracks.length < 2) return;
    reorder((current) => shiftRows(current, new Set([index]), delta));
  };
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
  const hasTracks = tracks.length > 0;
  return (
    <div className="audiobody">
      <div className="audiohead">
        <div>
          <div className="audiotitle">Audio</div>
          <div className="audiosub">
            {!hasTracks
              ? "No audio tracks yet."
              : needed === 0
                ? "No track needs converting."
                : allDone
                  ? `All ${needed} converted.`
                  : `${done} of ${needed} converted.`}
          </div>
          <JobLogBar jobLog={jobLog} />
        </div>
        <div className="audioactions">
          <Button
            variant={hasTracks ? "ghost" : "primary"}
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
            disabled={locked || !hasTracks}
            title="Fill in the track names from the source titles. Nothing is saved yet."
            onClick={() =>
              setForm((current) => ({
                ...current,
                drafts: current.drafts.map((draft, index) => ({
                  ...draft,
                  mkvName:
                    tracks[index].commentary && draft.mkvName.trim() ? draft.mkvName : suggestedName(tracks[index]),
                })),
              }))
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
            variant={dirty || allDone || !hasTracks ? "default" : "primary"}
            disabled={locked || !hasTracks || Boolean(blockedReason) || dirty}
            title={
              dirty
                ? "Save the changes first."
                : !hasTracks
                  ? "Add audio first."
                  : (blockedReason ?? "film audio")
            }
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
            Extra dub: {dubs.map((index) => `${drafts[index].lang} (track ${order.indexOf(index) + 1})`).join(", ")}
            <small>Usually only the original language, one English dub and commentaries are kept.</small>
          </span>
          <Button
            size="sm"
            disabled={locked}
            onClick={() =>
              setForm((current) => ({
                ...current,
                drafts: current.drafts.map((draft, index) => (dubs.includes(index) ? { ...draft, engine: "skip", fmt: "" } : draft)),
              }))
            }
          >
            {dubs.length === 1 ? "Leave it out" : "Leave them out"}
          </Button>
        </div>
      ) : null}

      {hasTracks ? (
        <fieldset className="audioform" disabled={locked}>
          <table className={`audiotable${drag.dragged ? " audiodragging" : ""}`} aria-label="Audio tracks">
            <thead>
              <tr>
                <th scope="col" title="Drag a row or use its arrows to change the order in the final file.">
                  <span className="sr-only">Order</span>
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
            <tbody ref={bodyRef}>
              {order.map((index, place) => {
                const track = tracks[index];
                return (
                <AudioRow
                  key={track.index}
                  track={track}
                  tier={film.tier}
                  draft={drafts[index]}
                  errors={checks[index].errors.join(" ")}
                  notes={checks[index].notes.join(" ")}
                  open={open.has(track.index)}
                  place={place + 1}
                  total={tracks.length}
                  dragging={drag.dragged?.has(index) ?? false}
                  drop={drag.target?.index === index ? drag.target.position : null}
                  draggable={tracks.length > 1 && !locked}
                  onMove={(delta) => moveTrack(index, delta)}
                  drag={drag}
                  onToggle={toggle}
                  onChange={change}
                  onRemove={
                    track.addedFrom ? (index) => (tracks[index].file ? setRemoving(index) : void removeTrack(index)) : undefined
                  }
                  removeDisabled={locked || dirty}
                  onOpenShimLog={onOpenShimLog}
                />
                );
              })}
            </tbody>
          </table>
        </fieldset>
      ) : (
        <EmptyState
          icon="info"
          title="No audio tracks"
          description="The source file of this film has no audio. Add a video or audio file — an MKV remux, FLAC, DTS, AC-3 and others — to use its tracks."
        />
      )}
      {removing !== null && tracks[removing] ? (
        <ConfirmDialog
          title="Remove this audio track?"
          description={`${tracks[removing].mkvName || tracks[removing].title || `Track ${removing + 1}`} leaves the list, and its converted file ${tracks[removing].file} is deleted. The file it was added from stays. To keep the converted file, choose Leave out instead.`}
          confirmLabel="Remove and delete"
          danger
          onConfirm={() => {
            setRemoving(null);
            void removeTrack(removing);
          }}
          onClose={() => setRemoving(null)}
        />
      ) : null}
    </div>
  );
}

export function AudioScreen(props: AudioScreenProps) {
  return <AudioForm {...props} />;
}
