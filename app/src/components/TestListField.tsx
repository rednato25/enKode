import { useId } from "react";
import { normalizeCrfList } from "../lib/batch";
import { Segmented } from "./Segmented";

interface TestListFieldProps {
  /** "auto" or the typed CRF list. */
  value: string;
  autoSupported: boolean;
  onChange: (value: string) => void;
  onSubmit?: () => void;
}

const DEFAULT_LIST = "17, 18, 19";

/** Which CRFs to test: the engine's choice, or a list. */
export function TestListField({ value, autoSupported, onChange, onSubmit }: TestListFieldProps) {
  const id = useId();
  const auto = value.trim().toLowerCase() === "auto";
  const invalid = !auto && normalizeCrfList(value) === null;
  return (
    <div className="testlist">
      {autoSupported ? (
        <Segmented
          label="CRFs to test"
          options={[
            { value: "auto", label: "Auto" },
            { value: "list", label: "CRF list" },
          ]}
          value={auto ? "auto" : "list"}
          onChange={(mode) => onChange(mode === "auto" ? "auto" : auto ? DEFAULT_LIST : value)}
        />
      ) : null}
      {auto ? (
        <span className="note">2 or 3 CRFs per film, starting from your earlier results.</span>
      ) : (
        <>
          <label className="sr-only" htmlFor={id}>
            CRF list
          </label>
          <input
            id={id}
            className="inp"
            value={value}
            spellCheck={false}
            autoComplete="off"
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-error` : undefined}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !onSubmit) return;
              event.preventDefault();
              onSubmit();
            }}
          />
          {invalid ? (
            <span className="testlist-error" id={`${id}-error`}>
              Enter up to 8 CRFs, for example 17, 18.5, 19.
            </span>
          ) : null}
        </>
      )}
    </div>
  );
}
