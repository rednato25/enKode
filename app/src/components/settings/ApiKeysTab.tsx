import { useState } from "react";
import { readItsubdlTmdbKey } from "../../lib/bridge";
import { errorText } from "../../lib/errors";
import type { BridgeSettings } from "../../lib/settings";
import { Button } from "../Button";
import { Field } from "../Field";

interface SecretFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}

/** A key that stays masked until the user asks to see it. */
function SecretField({ id, label, value, onChange }: SecretFieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <Field label={label} htmlFor={id}>
      <div className="secretfield">
        <input
          id={id}
          className="inp"
          type={shown ? "text" : "password"}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="Not set"
          autoComplete="off"
          spellCheck={false}
        />
        <Button
          size="sm"
          variant="ghost"
          disabled={!value}
          aria-pressed={shown}
          aria-label={`${shown ? "Hide" : "Show"} ${label}`}
          onClick={() => setShown((current) => !current)}
        >
          {shown ? "Hide" : "Show"}
        </Button>
      </div>
    </Field>
  );
}

interface ApiKeysTabProps {
  draft: BridgeSettings;
  onChange: (patch: Partial<BridgeSettings>) => void;
}

export function ApiKeysTab({ draft, onChange }: ApiKeysTabProps) {
  const [message, setMessage] = useState<string | null>(null);

  const loadFromItsubdl = async () => {
    setMessage(null);
    try {
      const key = await readItsubdlTmdbKey();
      if (key) onChange({ tmdbApiKey: key });
      setMessage(key ? "TMDb key loaded. Save to keep it." : "The itsubdl config on this computer has no TMDb key.");
    } catch (caught) {
      setMessage(`Could not read the itsubdl config: ${errorText(caught)}`);
    }
  };

  return (
    <div className="settings-keys">
      <SecretField
        id="settings-tmdb-key"
        label="TMDb key (v3)"
        value={draft.tmdbApiKey}
        onChange={(tmdbApiKey) => onChange({ tmdbApiKey })}
      />
      <div className="settings-inline">
        <Button variant="ghost" size="sm" onClick={() => void loadFromItsubdl()}>
          Load from the itsubdl config
        </Button>
        <span className="note" role="status">
          {message ?? "Finds the IMDb and TMDb IDs of a film."}
        </span>
      </div>
      <SecretField
        id="settings-tvdb-key"
        label="TVDB key (v4)"
        value={draft.tvdbApiKey}
        onChange={(tvdbApiKey) => onChange({ tvdbApiKey })}
      />
      <div className="note">Optional. Finds the TVDB ID. Both keys are saved on this computer only.</div>
    </div>
  );
}
