import { Fragment, memo, useId, useState } from "react";
import type { AudioTrackData, Film } from "../../data/types";
import { addedDelayLabel } from "../../lib/audioFiles";
import {
  AUDIO_NAME_PRESETS,
  AUDIO_OUTPUTS,
  audioOutput,
  SHIM_LAYOUTS,
  suggestedBitrate,
  suggestedName,
  usualOutputs,
  type AudioDraft,
} from "../../lib/audioForm";
import { translateEngineText } from "../../lib/plan";
import { Button } from "../Button";
import { Field } from "../Field";

interface AudioRowProps {
  track: AudioTrackData;
  tier: Film["tier"];
  draft: AudioDraft;
  /** Joined with newlines, so an unchanged row does not render again. */
  errors: string;
  notes: string;
  open: boolean;
  onToggle: (index: number) => void;
  onChange: (index: number, patch: Partial<AudioDraft>) => void;
  onRemove?: (index: number) => void;
  removeDisabled?: boolean;
  onOpenShimLog?: (relativePath: string) => void;
}

/** Not an output: shows the whole list. */
const OTHER = "other";

function status(track: AudioTrackData, draft: AudioDraft): { label: string; tone: string } {
  if (draft.engine === "skip") return { label: "Left out", tone: "" };
  if (track.done) return { label: "Done", tone: "ok" };
  return { label: track.file ? "Has a file" : "To do", tone: "" };
}

export const AudioRow = memo(function AudioRow({
  track,
  tier,
  draft,
  errors,
  notes,
  open,
  onToggle,
  onChange,
  onRemove,
  removeDisabled = false,
  onOpenShimLog,
}: AudioRowProps) {
  const id = useId();
  const number = track.track + 1;
  const chosen = audioOutput(draft);
  const [allOutputs, setAllOutputs] = useState(false);
  const outputs = allOutputs ? AUDIO_OUTPUTS : usualOutputs(track, draft);
  const title = track.title || `Audio track ${number}`;
  const source = [track.src, track.label, track.lang].filter(Boolean).join(" ");
  const flags = [draft.default && "default", draft.commentary && "commentary"].filter(Boolean).join(", ");
  const { label, tone } = status(track, draft);
  const change = (patch: Partial<AudioDraft>) => onChange(track.index, patch);

  const chooseOutput = (value: string) => {
    if (value === OTHER) {
      setAllOutputs(true);
      return;
    }
    const next = AUDIO_OUTPUTS.find((item) => item.value === value);
    if (!next) return;
    const rate = Number(draft.bitrate);
    change({
      engine: next.engine,
      fmt: next.fmt,
      bitrate: next.rated && !(rate > 0) ? String(suggestedBitrate(track, next.fmt, tier)) : draft.bitrate,
    });
  };

  return (
    <Fragment>
      <tr className="audiotrackrow">
        <td className="audiotracknum">{number}</td>
        <td>
          <div className="audiotracktitle" title={title}>
            {title}
          </div>
          <div className="audiotracksub">
            {source}
            {flags ? `, ${flags}` : ""}
          </div>
          {track.addedFrom ? (
            <div className="audiotracksub audiotrackfrom" title={track.addedFrom.file}>
              Added from {track.addedFrom.name}
              {track.delayMs ? (
                <span className="audiotrackdelay" title="The audio starts this many milliseconds after the picture; it is applied at mux.">
                  {" "}· {addedDelayLabel(track.delayMs)}
                </span>
              ) : null}
            </div>
          ) : null}
        </td>
        <td>
          <select
            className="inp"
            value={chosen?.value ?? ""}
            aria-label={`Output for track ${number}`}
            title={chosen?.title}
            onChange={(event) => chooseOutput(event.target.value)}
          >
            {chosen ? null : <option value="">{`${draft.engine} ${draft.fmt}`.trim() || "Choose"}</option>}
            {outputs.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
            {allOutputs ? null : <option value={OTHER}>Other formats…</option>}
          </select>
        </td>
        <td>
          {chosen && !chosen.rated ? (
            <span className="audionone">—</span>
          ) : (
            <input
              className="inp"
              value={draft.bitrate}
              inputMode="numeric"
              aria-label={`Bitrate for track ${number}`}
              onChange={(event) => change({ bitrate: event.target.value })}
              spellCheck={false}
            />
          )}
        </td>
        <td>
          <div className="audionamewrap">
            <input
              className="inp"
              value={draft.mkvName}
              title={draft.mkvName}
              aria-label={`Track name for track ${number}`}
              onChange={(event) => change({ mkvName: event.target.value })}
              spellCheck={false}
            />
            <select
              className="inp audionamepreset"
              value=""
              title="Choose a common name"
              aria-label={`Common names for track ${number}`}
              onChange={(event) => change({ mkvName: event.target.value })}
            >
              <option value="" hidden />
              {[...new Set([suggestedName(track), ...AUDIO_NAME_PRESETS])].map((preset) => (
                <option key={preset}>{preset}</option>
              ))}
            </select>
          </div>
        </td>
        <td>
          <span className={`audiostatus ${tone}`}>{label}</span>
        </td>
        <td className="audiodetailcell">
          <div className="audiodetailbuttons">
            <Button
              size="sm"
              variant="ghost"
              className="audiodetailsbtn"
              aria-expanded={open}
              aria-controls={id}
              aria-label={`${open ? "Hide" : "Show"} details for track ${number}`}
              onClick={() => onToggle(track.index)}
            >
              {open ? "Hide" : "Details"}
            </Button>
            {track.addedFrom && onRemove ? (
              <Button
                size="sm"
                variant="ghost"
                className="audioremovebtn"
                disabled={removeDisabled}
                title={
                  removeDisabled
                    ? "Save or discard the current edits before removing a track."
                    : "Remove this added track from the list and delete its converted audio file. The film source is not changed."
                }
                onClick={() => onRemove(track.index)}
              >
                Remove
              </Button>
            ) : null}
          </div>
        </td>
      </tr>
      {errors || notes ? (
        <tr className="audiomessagerow">
          <td />
          <td colSpan={6}>
            {errors ? (
              <div className="video-error" role="alert">
                {errors}
              </div>
            ) : null}
            {notes ? <div className="video-warning">{notes}</div> : null}
          </td>
        </tr>
      ) : null}
      <tr className="audiodetailrow" id={id} hidden={!open}>
        <td />
        <td colSpan={6}>
          <div className="audiodetailgrid">
            <Field label="Language" htmlFor={`${id}-lang`}>
              <input
                id={`${id}-lang`}
                className="inp"
                value={draft.lang}
                onChange={(event) => change({ lang: event.target.value })}
                spellCheck={false}
              />
            </Field>
            {draft.engine !== "skip" ? (
              <Field
                label="Delay (ms)"
                htmlFor={`${id}-delay`}
                info="Audio starts this many milliseconds after the picture. Positive delays it, negative plays it earlier. Saving then running mux applies it; the audio is not converted again."
              >
                <input
                  id={`${id}-delay`}
                  className="inp"
                  value={draft.delayMs}
                  inputMode="numeric"
                  aria-label={`Delay in milliseconds for track ${number}`}
                  onChange={(event) => change({ delayMs: event.target.value })}
                  spellCheck={false}
                />
              </Field>
            ) : null}
            <Field label="Downmix" htmlFor={`${id}-downmix`} info="Channels to mix down to, for example 6. Empty keeps the source layout.">
              <input
                id={`${id}-downmix`}
                className="inp"
                value={draft.downmix}
                onChange={(event) => change({ downmix: event.target.value })}
                spellCheck={false}
              />
            </Field>
            {draft.engine === "shim" && SHIM_LAYOUTS[track.channels ?? 0] ? (
              <Field label="Channel layout" htmlFor={`${id}-layout`}>
                <select id={`${id}-layout`} className="inp" value={draft.layout} onChange={(event) => change({ layout: event.target.value })}>
                  <option value="">As the source says</option>
                  {SHIM_LAYOUTS[track.channels ?? 0].map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            <Field label="File" htmlFor={`${id}-file`}>
              <input
                id={`${id}-file`}
                className="inp"
                value={draft.file}
                onChange={(event) => change({ file: event.target.value })}
                placeholder="audio/01.flac"
                spellCheck={false}
              />
            </Field>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.default}
                onChange={(event) => change({ default: event.target.checked })}
              />
              Default
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={draft.commentary}
                onChange={(event) => change({ commentary: event.target.checked })}
              />
              Commentary
            </label>
          </div>
          <div className="audioplanline">
            Planned: {translateEngineText(track.action) || "nothing"}. Source stream #{track.stream ?? "?"}.
            {track.shimLog && onOpenShimLog ? (
              <button type="button" className="linkbutton" onClick={() => onOpenShimLog(track.shimLog!)}>
                Open the conversion log
              </button>
            ) : null}
          </div>
        </td>
      </tr>
    </Fragment>
  );
});
