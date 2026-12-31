import type { Film } from "../../data/types";
import {
  isValidNewFilmBitrate,
  isValidNewFilmCrf,
  PRESETS,
  type AfterCreate,
  type Codec,
  type NewFilmSettings,
  type Recipe,
  type Tier,
} from "../../lib/newFilm";
import { filmLabel } from "../../lib/series";
import { Field } from "../Field";
import { Segmented } from "../Segmented";
import { TestListField } from "../TestListField";

interface NewFilmSettingsFormProps {
  settings: NewFilmSettings;
  onChange: (patch: Partial<NewFilmSettings>) => void;
  single: boolean;
  films: Film[];
  testsSupported: boolean;
  copySupported: boolean;
  /** Releases whose film folder is gone. */
  recipes?: readonly Recipe[];
}

/** Settings shared by every film being created. */
export function NewFilmSettingsForm({
  settings,
  onChange,
  single,
  films,
  testsSupported,
  copySupported,
  recipes = [],
}: NewFilmSettingsFormProps) {
  const compact = settings.tier === "compact";
  const after: { value: AfterCreate; label: string }[] = [
    { value: "nothing", label: "Nothing" },
    ...(testsSupported && !compact ? [{ value: "tests" as const, label: "Queue tests" }] : []),
    { value: "encode", label: "Queue encode" },
  ];
  const crfError = !compact && settings.after !== "tests" && !isValidNewFilmCrf(settings.crf);
  const bitrateError = compact && !isValidNewFilmBitrate(settings.bitrate);

  return (
    <div className="nf-settings">
      <Field label="Codec">
        <Segmented
          label="Codec"
          options={["x264", "x265"]}
          value={settings.codec}
          onChange={(codec) => onChange({ codec: codec as Codec })}
        />
      </Field>
      <Field label="Tier">
        <Segmented
          label="Tier"
          options={[
            { value: "transparent", label: "Transparent", title: "Constant quality (CRF)" },
            { value: "compact", label: "Compact", title: "2-pass at a fixed bitrate" },
          ]}
          value={settings.tier}
          onChange={(tier) => onChange({ tier: tier as Tier })}
        />
      </Field>
      <Field label="Preset" htmlFor="nf-preset">
        <select
          id="nf-preset"
          className="inp"
          value={settings.preset}
          onChange={(event) => onChange({ preset: event.target.value })}
        >
          {PRESETS.map((preset) => (
            <option key={preset}>{preset}</option>
          ))}
        </select>
      </Field>

      <Field label="After creating" className="nf-after">
        <Segmented
          label="After creating"
          options={after}
          value={settings.after}
          onChange={(value) => onChange({ after: value as AfterCreate })}
        />
      </Field>
      {compact ? (
        <Field label="Bitrate (kb/s)" htmlFor="nf-rate" className="nf-rate">
          <input
            id="nf-rate"
            className="inp"
            value={settings.bitrate}
            inputMode="numeric"
            spellCheck={false}
            aria-invalid={bitrateError}
            onChange={(event) => onChange({ bitrate: event.target.value })}
          />
          {bitrateError ? <span className="nf-error">Enter a whole number.</span> : null}
        </Field>
      ) : settings.after === "tests" ? (
        <Field label="CRFs to test" className="nf-rate">
          <TestListField value={settings.tests} autoSupported onChange={(tests) => onChange({ tests })} />
        </Field>
      ) : (
        <Field
          label={settings.after === "encode" ? "CRF to encode" : "Starting CRF"}
          htmlFor="nf-rate"
          className="nf-rate"
        >
          <input
            id="nf-rate"
            className="inp"
            value={settings.crf}
            inputMode="decimal"
            spellCheck={false}
            aria-invalid={crfError}
            onChange={(event) => onChange({ crf: event.target.value.replace(",", ".") })}
          />
          {crfError ? <span className="nf-error">Enter a number from 0 to 51.</span> : null}
          {settings.after === "encode" && !crfError ? (
            <span className="nf-hint">Encodes at this CRF without any tests.</span>
          ) : null}
        </Field>
      )}

      {copySupported ? (
        <Field label="Copy settings from" htmlFor="nf-copy" className="nf-copy">
          <select
            id="nf-copy"
            className="inp"
            value={settings.copyFrom}
            title="Tune, filters, crop, audio plan and subtitles policy. Never the CRF."
            onChange={(event) => onChange({ copyFrom: event.target.value })}
          >
            <option value="">No film</option>
            {films.map((film) =>
              film.path ? (
                <option key={film.id} value={film.path}>
                  {filmLabel(film)}
                  {film.year ? ` (${film.year})` : ""}, {film.codec} {film.tier}
                </option>
              ) : null,
            )}
            {recipes.length ? (
              <optgroup label="Released, folder deleted">
                {recipes.map((recipe) => (
                  <option key={recipe.file} value={recipe.file}>
                    {recipe.name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </Field>
      ) : null}
      <div className="nf-checks">
        <label className="check" title="film edges">
          <input
            type="checkbox"
            checked={settings.runEdges}
            onChange={(event) => onChange({ runEdges: event.target.checked })}
          />
          Look for dirty lines
        </label>
        {single ? (
          <label className="check">
            <input
              type="checkbox"
              checked={settings.openAfter}
              onChange={(event) => onChange({ openAfter: event.target.checked })}
            />
            Open in VSView when done
          </label>
        ) : null}
      </div>
    </div>
  );
}
