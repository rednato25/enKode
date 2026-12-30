import { TUNE_INFO } from "../../lib/encoderOptions";
import { CODECS, encoderForm, sameForm, type EncoderDefaults, type EncoderDefaultsForm } from "../../lib/encoderDefaults";
import { TUNE_KEYS } from "../../lib/videoForm";
import { Button } from "../Button";

interface EncoderDefaultsTabProps {
  data: EncoderDefaults | null;
  form: EncoderDefaultsForm | null;
  error: string | null;
  disabled: boolean;
  onChange: (form: EncoderDefaultsForm) => void;
}

export function EncoderDefaultsTab({ data, form, error, disabled, onChange }: EncoderDefaultsTabProps) {
  const problem = error ? (
    <div className="engine-warning" role="alert">
      {error}
    </div>
  ) : null;
  if (!data || !form) return problem ?? <div className="note">Reading the encoder defaults…</div>;
  const builtIn = encoderForm(data, "built_in");
  return (
    <div className="audio-defaults">
      {problem}
      <div className="settings-help">
        For new Transparent films. Films you already created keep their settings, and Compact films use the built-in ones.
      </div>
      <table className="audio-defaults-table">
        <thead>
          <tr>
            <th scope="col">Setting</th>
            {CODECS.map((codec) => (
              <th scope="col" key={codec}>
                {codec}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {TUNE_KEYS.map((key) => (
            <tr key={key}>
              <th scope="row" title={TUNE_INFO[key]?.help}>
                {key}
              </th>
              {CODECS.map((codec) => (
                <td key={codec}>
                  {key in form[codec] ? (
                    <input
                      className="inp audio-default-input"
                      value={form[codec][key]}
                      disabled={disabled}
                      aria-label={`${codec} ${key}`}
                      title={`Built in: ${builtIn[codec][key]}`}
                      spellCheck={false}
                      onChange={(event) => onChange({ ...form, [codec]: { ...form[codec], [key]: event.target.value } })}
                    />
                  ) : (
                    "–"
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <Button size="sm" variant="ghost" disabled={disabled || sameForm(form, builtIn)} onClick={() => onChange(builtIn)}>
          Use the built-in settings
        </Button>
      </div>
    </div>
  );
}
