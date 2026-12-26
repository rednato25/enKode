import type { Film } from "../data/types";
import {
  TOGGLE_FIELDS,
  TUNE_INFO,
  VALUE_FIELDS,
  defaultTune,
  readFlagValue,
  setToggleEnabled,
  toggleEnabled,
  writeFlagValue,
  type Codec,
} from "../lib/encoderOptions";
import { Button } from "./Button";
import { BframesHint } from "./BframesHint";
import { Field } from "./Field";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

interface AdvancedEncoderDialogProps {
  film: Film;
  tune: Record<string, string>;
  extra: string;
  errors: string[];
  warnings: string[];
  canSave: boolean;
  preview: string;
  onTuneChange: (key: string, value: string) => void;
  onExtraChange: (value: string) => void;
  onReset: () => void;
  onSave: () => void;
  onClose: () => void;
}

const TUNE_SECTIONS = [
  { key: "psy", title: "Psy / AQ" },
  { key: "frame", title: "Frame" },
] as const;

export function AdvancedEncoderDialog({
  film,
  tune,
  extra,
  errors,
  warnings,
  canSave,
  preview,
  onTuneChange,
  onExtraChange,
  onReset,
  onSave,
  onClose,
}: AdvancedEncoderDialogProps) {
  const codec = film.codec as Codec;
  const defaults = defaultTune(codec, film.tier);
  const valueFields = VALUE_FIELDS.filter((field) => field.codecs.includes(codec));
  const toggleFields = TOGGLE_FIELDS.filter((field) => field.codecs.includes(codec));
  const tuneKeys = Object.keys(TUNE_INFO).filter(
    (key) => key !== "psy-rdoq" || codec === "x265",
  );

  const renderValueField = (field: (typeof VALUE_FIELDS)[number]) => (
    <Field
      key={field.key}
      label={field.label}
      htmlFor={`advanced-${field.key}`}
      title={field.help}
      info={field.help}
    >
      <input
        id={`advanced-${field.key}`}
        className="inp"
        value={readFlagValue(extra, field.flag)}
        onChange={(event) => onExtraChange(writeFlagValue(extra, field.flag, event.target.value))}
        placeholder={`default: ${field.defaultValue(codec, film.tier)}`}
        title={field.help}
        spellCheck={false}
      />
    </Field>
  );

  return (
    <Modal labelledBy="advanced-encoder-title" onClose={onClose}>
      <div className="mhead">
        <h2 id="advanced-encoder-title">Advanced encoder settings for {film.codec}</h2>
        <span className="hint">Built-in defaults; extra flags run last</span>
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <div className="advancedintro">
          These settings apply to this film only. Placeholders show built-in defaults.
        </div>

        {errors.length ? (
          <div className="advancederrors">
            {errors.map((error) => (
              <div className="video-error" key={error} role="alert">
                {error}
              </div>
            ))}
          </div>
        ) : null}
        {warnings.length ? (
          <div className="advancedwarnings">
            {warnings.map((warning) => (
              <div className="video-warning" key={warning}>
                {warning}
              </div>
            ))}
          </div>
        ) : null}

        <section className="advancedsection">
          <h3>Rate control</h3>
          <div className="advancedgrid">
            {valueFields
              .filter((field) => field.section === "rate")
              .map(renderValueField)}
          </div>
        </section>

        <section className="advancedsection">
          <h3>Analysis</h3>
          <div className="advancedgrid">
            {valueFields
              .filter((field) => field.section === "analysis")
              .map(renderValueField)}
          </div>
        </section>

        {TUNE_SECTIONS.map((section) => (
          <section className="advancedsection" key={section.key}>
            <h3>{section.title}</h3>
            <div className="advancedgrid">
              {tuneKeys
                .filter((key) => TUNE_INFO[key].section === section.key)
                .map((key) => {
                  const info = TUNE_INFO[key];
                  return (
                    <Field
                      key={key}
                      label={info.label}
                      htmlFor={`advanced-tune-${key}`}
                      title={info.help}
                      info={info.help}
                    >
                      <input
                        id={`advanced-tune-${key}`}
                        className="inp"
                        value={tune[key] ?? ""}
                        onChange={(event) => onTuneChange(key, event.target.value)}
                        placeholder={`default: ${defaults[key] ?? "—"}`}
                        title={info.help}
                        inputMode={info.integer || key !== "psy-rd" ? "decimal" : undefined}
                        spellCheck={false}
                      />
                    </Field>
                  );
                })}
              {section.key === "frame"
                ? valueFields
                    .filter((field) => field.section === "frame")
                    .map(renderValueField)
                : null}
            </div>
            {section.key === "frame" ? <BframesHint film={film} /> : null}
          </section>
        ))}

        <section className="advancedsection">
          <h3>Misc</h3>
          <div className="advancedtoggles">
            {toggleFields.map((field) => (
              <label
                key={field.key}
                className="check advancedtoggle"
                title={field.help}
              >
                <input
                  type="checkbox"
                  checked={
                    field.positive
                      ? !toggleEnabled(extra, field)
                      : toggleEnabled(extra, field)
                  }
                  disabled={!field.enableFlag}
                  onChange={(event) =>
                    onExtraChange(
                      setToggleEnabled(
                        extra,
                        field,
                        field.positive ? !event.target.checked : event.target.checked,
                      ),
                    )
                  }
                />
                <span>{field.label}</span>
                {!field.enableFlag ? (
                  <span className="advancedfixed">house-fixed</span>
                ) : null}
              </label>
            ))}
          </div>
          {!toggleFields.length ? (
            <div className="note">No misc toggles for this codec.</div>
          ) : null}
        </section>

        <section className="advancedsection">
          <h3>Extra flags</h3>
          <div
            className="advancedlabel"
            title="Unsafe flags such as --pass, --output, --qpfile, --input, and --frames are refused."
          >
            Flags run after tune. Unsafe I/O flags are refused.
          </div>
          <textarea
            id="advanced-extra"
            className="inp codearea"
            value={extra}
            onChange={(event) => onExtraChange(event.target.value)}
            placeholder={`--me umh --rc-lookahead 40${codec === "x265" ? " --sao" : ""}`}
            spellCheck={false}
          />
        </section>

        <section className="advancedsection advancedpreview">
          <h3>Command preview</h3>
          <pre>{preview || "No changes to save."}</pre>
        </section>

        <div className="mfoot">
          <Button variant="ghost" onClick={onReset}>
            Reset to defaults
          </Button>
          <div className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="primary" disabled={!canSave} onClick={onSave}>
            Save advanced
          </Button>
        </div>
      </div>
    </Modal>
  );
}
