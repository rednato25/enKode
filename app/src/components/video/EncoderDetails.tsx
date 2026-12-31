import { useState } from "react";
import { changedDetails, defaultDetails, hdrLine } from "../../lib/encoderDetails";
import {
  readFlagValue,
  setToggleEnabled,
  TOGGLE_FIELDS,
  toggleEnabled,
  TUNE_INFO,
  VALUE_FIELDS,
  writeFlagValue,
  type EncoderValueField,
} from "../../lib/encoderOptions";
import { DITHERS, INT_TUNE_KEYS, RESIZE_KERNELS, TUNE_KEYS, tuneApplicable, tuneIsString, type VideoDraft } from "../../lib/videoForm";
import { BframesHint } from "../BframesHint";
import { Button } from "../Button";
import { Field } from "../Field";
import { HdrFields } from "./HdrFields";
import type { CheckedVideoCardProps } from "./types";

/** Only the fields of this codec are shown, so its name says nothing. */
const plain = (label: string) => label.replace(/ \(x26[45]\)$/, "");

/** Everything that rarely changes, in one closed section. Its header says what differs from the defaults. */
export function EncoderDetails({ film, draft, setDraft, check }: CheckedVideoCardProps) {
  const [open, setOpen] = useState(false);
  const { codec, tier } = film;
  const errors = check.detailErrors;
  const set = (patch: Partial<VideoDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const defaults = defaultDetails(film);
  const changed = changedDetails(film, draft);
  const hdr = hdrLine(film, draft);
  const fields = VALUE_FIELDS.filter((field) => field.codecs.includes(codec));
  // A switch without a way back is not a setting.
  const toggles = TOGGLE_FIELDS.filter((field) => field.codecs.includes(codec) && field.enableFlag);

  const flag = (field: EncoderValueField) => (
    <Field key={field.key} label={plain(field.label)} htmlFor={`encoder-${field.key}`} info={field.help}>
      <input
        id={`encoder-${field.key}`}
        className="inp"
        value={readFlagValue(draft.x265Extra, field.flag)}
        onChange={(event) => set({ x265Extra: writeFlagValue(draft.x265Extra, field.flag, event.target.value) })}
        placeholder={field.fromPreset && draft.preset !== "veryslow" ? "from the preset" : field.defaultValue(codec, tier)}
        spellCheck={false}
      />
    </Field>
  );
  const flags = (section: EncoderValueField["section"]) => fields.filter((field) => field.section === section).map(flag);

  return (
    <details
      className="card foldcard encoderdetails"
      open={open || errors.length > 0}
      onToggle={(event) => {
        // An error must not hide behind a closed section.
        if (errors.length) event.currentTarget.open = true;
        setOpen(event.currentTarget.open);
      }}
    >
      <summary>
        <h2>Encoder details</h2>
        <span className="encoderdetails-summary" title={changed.join(", ") || undefined}>
          {[hdr, changed.join(", ") || (hdr ? "the rest at the defaults" : "all at the defaults")].filter(Boolean).join("; ")}
        </span>
      </summary>
      {errors.length ? (
        <div className="formmessages">
          {errors.map((error) => (
            <div className="video-error" key={error} role="alert">
              {error}
            </div>
          ))}
        </div>
      ) : null}

      <div className="encodergroups">
        {film.hasHdr ? (
          <section>
            <h3>HDR</h3>
            <HdrFields film={film} draft={draft} setDraft={setDraft} />
          </section>
        ) : null}

        <section>
          <h3>Tune</h3>
          <div className="encodergrid">
            {TUNE_KEYS.filter((key) => tuneApplicable(key, codec)).map((key) => (
              <Field key={key} label={plain(TUNE_INFO[key].label)} htmlFor={`video-tune-${key}`} info={TUNE_INFO[key].help}>
                <input
                  id={`video-tune-${key}`}
                  className="inp"
                  value={draft.tune[key] ?? ""}
                  onChange={(event) => {
                    const { value } = event.target;
                    setDraft((current) => ({ ...current, tune: { ...current.tune, [key]: value } }));
                  }}
                  placeholder={defaults.tune[key]}
                  inputMode={tuneIsString(key, codec) ? undefined : INT_TUNE_KEYS.has(key) ? "numeric" : "decimal"}
                  spellCheck={false}
                />
              </Field>
            ))}
          </div>
          <BframesHint film={film} />
        </section>

        <section>
          <h3>Picture</h3>
          <div className="encodergrid">
            <Field label="Resize kernel" htmlFor="video-resize" info="Used when the size differs from the cropped picture.">
              <select id="video-resize" className="inp" value={draft.resize} onChange={(event) => set({ resize: event.target.value })}>
                {RESIZE_KERNELS.map((kernel) => (
                  <option key={kernel}>{kernel}</option>
                ))}
              </select>
            </Field>
            <Field label="Dither" htmlFor="video-dither" info="How the picture is brought to the bit depth of the encode.">
              <select id="video-dither" className="inp" value={draft.dither} onChange={(event) => set({ dither: event.target.value })}>
                {DITHERS.map((dither) => (
                  <option key={dither}>{dither}</option>
                ))}
              </select>
            </Field>
          </div>
        </section>

        <section>
          <h3>Rate control</h3>
          <div className="encodergrid">{flags("rate")}</div>
        </section>
        <section>
          <h3>Analysis</h3>
          <div className="encodergrid">{flags("analysis")}</div>
        </section>
        <section>
          <h3>Frames</h3>
          <div className="encodergrid">{flags("frame")}</div>
        </section>

        {toggles.length ? (
          <section>
            <h3>Switches</h3>
            <div className="encoderswitches">
              {toggles.map((field) => {
                const disabled = toggleEnabled(draft.x265Extra, field);
                return (
                  <label key={field.key} className="check" title={field.help}>
                    <input
                      type="checkbox"
                      checked={field.positive ? !disabled : disabled}
                      onChange={(event) =>
                        set({
                          x265Extra: setToggleEnabled(draft.x265Extra, field, field.positive ? !event.target.checked : event.target.checked),
                        })
                      }
                    />
                    {field.label}
                  </label>
                );
              })}
            </div>
          </section>
        ) : null}

        <section>
          <h3>
            <label htmlFor="video-extra">Extra flags</label>
          </h3>
          <textarea
            id="video-extra"
            className="inp codearea"
            rows={2}
            value={draft.x265Extra}
            onChange={(event) => set({ x265Extra: event.target.value })}
            placeholder="for example --deblock -2:-2"
            aria-describedby="video-extra-note"
            spellCheck={false}
          />
          <p className="videonote" id="video-extra-note">
            Added after everything else, so they win. The fields under Rate control, Analysis, Frames and Switches write here.
          </p>
        </section>
      </div>
      <Button
        size="sm"
        variant="ghost"
        disabled={!changed.length}
        title="Tune, picture and flags as in a new film. HDR stays. Nothing is saved yet."
        onClick={() => setDraft((current) => ({ ...current, ...defaults, tune: { ...current.tune, ...defaults.tune } }))}
      >
        Reset to defaults
      </Button>
    </details>
  );
}
