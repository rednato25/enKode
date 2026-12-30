import { useId, useRef, useState } from "react";
import type { Film } from "../../data/types";
import {
  addVariantSuggestion,
  buildVariantSpec,
  describeVariantSettings,
  filterVariantSuggestions,
  variantSuggestions,
  type VariantSuggestion,
} from "../../lib/variantBuilder";
import { Button } from "../Button";
import { Field } from "../Field";
import { Icon } from "../Icon";

export const MAX_VARIANTS = 3;

interface VariantEditorProps {
  film: Film;
  variants: readonly string[];
  max?: number;
  onAdd: (spec: string) => void;
  onClose: () => void;
}

/** A test with other settings than the film, next to the plain CRF tests. */
export function VariantEditor({ film, variants, max = MAX_VARIANTS, onAdd, onClose }: VariantEditorProps) {
  const id = useId();
  const { codec, tier } = film;
  const tune = film.videoConfig?.tune;
  const [name, setName] = useState("");
  const [settings, setSettings] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [listOpen, setListOpen] = useState(false);
  const [openHelp, setHelpId] = useState<string | null>(null);
  const settingsInput = useRef<HTMLInputElement>(null);
  const matches = filterVariantSuggestions(
    variantSuggestions(codec, tier, tune, film.videoConfig?.x265_extra),
    query,
  );
  const helpId = matches.some((item) => item.id === openHelp) ? openHelp : null;
  const description = describeVariantSettings(settings, codec, tier, tune);

  const add = () => {
    const spec = buildVariantSpec(name, settings);
    const specName = spec?.split(":")[0];
    const problem = !name.trim()
      ? "Give the variant a short name, for example aq085."
      : (description.errors[0] ??
        (!spec
          ? "Write the settings as key=value; key=value."
          : variants.some((item) => item.split(":")[0] === specName)
            ? `There is already a variant "${specName}".`
            : variants.length >= max
              ? `At most ${max} variants per run.`
              : null));
    setError(problem);
    if (problem || !spec) return;
    onAdd(spec);
    setNotice(`${specName} added. Change the fields to add another.`);
    setListOpen(false);
    setHelpId(null);
  };

  const useSetting = (suggestion: VariantSuggestion) => {
    setSettings((current) => addVariantSuggestion(current, suggestion));
    setListOpen(false);
    setHelpId(null);
    setError(null);
    setNotice(null);
    settingsInput.current?.focus();
  };

  return (
    <div className="variantedit">
      <Field label="Name" htmlFor={`${id}-name`}>
        <input
          id={`${id}-name`}
          className="inp"
          value={name}
          placeholder="e.g. aq085"
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
            setNotice(null);
          }}
          spellCheck={false}
        />
      </Field>
      <Field label="Settings" htmlFor={`${id}-settings`}>
        <input
          id={`${id}-settings`}
          ref={settingsInput}
          className="inp"
          value={settings}
          placeholder="aq-strength=0.85; psy-rd=1.1"
          onChange={(event) => {
            setSettings(event.target.value);
            setError(null);
            setNotice(null);
          }}
          spellCheck={false}
        />
      </Field>
      <div className="variant-actions">
        <Button size="sm" variant="primary" onClick={add}>
          Add
        </Button>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
      {notice ? (
        <div className="variant-notice" role="status">
          {notice}
        </div>
      ) : null}
      <div
        className="variant-suggest"
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (!next || !event.currentTarget.contains(next)) setListOpen(false);
        }}
      >
        <label className="sr-only" htmlFor={`${id}-find`}>
          Find a setting
        </label>
        <input
          id={`${id}-find`}
          className="inp"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onFocus={() => setListOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              setListOpen(false);
              event.currentTarget.blur();
            }
          }}
          aria-expanded={listOpen}
          aria-controls={`${id}-list`}
          placeholder="Find a setting: aq-strength, psy, deblock, sao"
          spellCheck={false}
        />
        {listOpen ? (
          <div
            id={`${id}-list`}
            className="variant-suggest-list"
            aria-label="Encoder settings"
          >
            {matches.map((item) => {
              const helpOpen = helpId === item.id;
              return (
                <div className="variant-suggest-cell" key={item.id}>
                  <button
                    type="button"
                    className="variant-suggest-item"
                    title="Use this setting"
                    onClick={() => useSetting(item)}
                  >
                    <span className="variant-suggest-title">
                      <span className="variant-suggest-name">{item.label}</span>
                      <span className="variant-suggest-kind">{item.group}</span>
                    </span>
                    <code>{item.snippet}</code>
                    <span className="variant-suggest-current">{item.currentNote}</span>
                  </button>
                  <button
                    type="button"
                    className="variant-suggest-helpbtn"
                    aria-label={`${helpOpen ? "Hide" : "Show"} help for ${item.label}`}
                    aria-expanded={helpOpen}
                    title="What this setting does and when to change it"
                    onClick={() => setHelpId(helpOpen ? null : item.id)}
                  >
                    <Icon name="info" size={13} />
                  </button>
                  {helpOpen ? (
                    <div className="variant-suggest-detail">{item.help}</div>
                  ) : null}
                </div>
              );
            })}
            {!matches.length ? (
              <div className="variant-suggest-empty">
                No setting matches “{query}”. Try aq, psy, deblock or sao.
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {description.changes.length ? (
        <div className="variant-meaning" aria-live="polite">
          <span className="variant-meaning-label">What this variant changes</span>
          {description.changes.map((change, index) => (
            <div className="variant-meaning-row" key={`${change.key}-${index}`}>
              <b>{change.label}</b>
              <code>
                {change.kind === "tune"
                  ? `${change.key}=${change.value}`
                  : `extra=${change.value}`}
              </code>
              {change.kind === "tune" && change.before !== undefined ? (
                <span className="variant-before-after">
                  {change.before === change.value
                    ? `${change.before} (same as now)`
                    : `${change.before} → ${change.value}`}
                </span>
              ) : (
                <span className="variant-before-after">
                  appended after the film&apos;s extra flags
                </span>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {description.warnings.length ? (
        <div className="variant-warning" role="status">
          {description.warnings.map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        </div>
      ) : null}
      {error || description.errors.length ? (
        <div className="variant-error" role="alert">
          {error ? <div>{error}</div> : null}
          {description.errors.map((error) => (
            <div key={error}>{error}</div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
