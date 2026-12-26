import { TUNE_INFO } from "../../lib/encoderOptions";
import { INT_TUNE_KEYS, TUNE_KEYS, tuneApplicable, tuneIsString } from "../../lib/videoForm";
import { BframesHint } from "../BframesHint";
import { Field } from "../Field";
import type { VideoCardProps } from "./types";

export function TuneCard({ film, draft, setDraft }: VideoCardProps) {
  return (
    <section className="card videocard">
      <h2>Tune</h2>
      <div className="tune-grid">
        {TUNE_KEYS.filter((key) => tuneApplicable(key, film.codec)).map((key) => (
          <Field
            key={key}
            label={key}
            htmlFor={`video-tune-${key}`}
            title={TUNE_INFO[key]?.help}
            info={TUNE_INFO[key]?.help}
          >
            <input
              id={`video-tune-${key}`}
              className="inp"
              value={draft.tune[key] ?? ""}
              onChange={(event) => {
                const { value } = event.target;
                setDraft((current) => ({ ...current, tune: { ...current.tune, [key]: value } }));
              }}
              placeholder={tuneIsString(key, film.codec) ? "1.0:0.0" : undefined}
              inputMode={tuneIsString(key, film.codec) ? undefined : INT_TUNE_KEYS.has(key) ? "numeric" : "decimal"}
              spellCheck={false}
            />
          </Field>
        ))}
      </div>
      <BframesHint film={film} />
    </section>
  );
}
