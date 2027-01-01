import { useId, useMemo, useState } from "react";
import type { Film } from "../../data/types";
import { isOriginMatch, originOptions, searchOrigins } from "../../lib/subtitleOrigin";
import { Button } from "../Button";
import { SuggestInput } from "../description/SuggestInput";
import { Field } from "../Field";
import { Icon } from "../Icon";
import { Modal } from "../Modal";

export interface SubsBulkPatch {
  lang?: string;
  origin?: string;
  enabled?: boolean;
  sdh?: boolean;
  default?: boolean;
  forced?: boolean;
}

interface SubsBulkDialogProps {
  film: Film;
  count: number;
  total: number;
  onApply: (patch: SubsBulkPatch) => void;
  onClose: () => void;
}

function booleanMode(value: string): boolean | undefined {
  if (value === "on") return true;
  if (value === "off") return false;
  return undefined;
}

export function SubsBulkDialog({ film, count, total, onApply, onClose }: SubsBulkDialogProps) {
  const titleId = useId();
  const [lang, setLang] = useState("");
  const [origin, setOrigin] = useState("");
  const origins = useMemo(() => originOptions(film), [film]);
  const [enabled, setEnabled] = useState("keep");
  const [sdh, setSdh] = useState("keep");
  const [defaultValue, setDefaultValue] = useState("keep");
  const [forced, setForced] = useState("keep");
  const hasChange =
    lang.trim() !== "" ||
    origin.trim() !== "" ||
    enabled !== "keep" ||
    sdh !== "keep" ||
    defaultValue !== "keep" ||
    forced !== "keep";

  const apply = () => {
    const patch: SubsBulkPatch = {};
    if (lang.trim()) patch.lang = lang.trim();
    if (origin.trim()) patch.origin = origin.trim();
    if (booleanMode(enabled) !== undefined) patch.enabled = booleanMode(enabled);
    if (booleanMode(sdh) !== undefined) patch.sdh = booleanMode(sdh);
    if (booleanMode(defaultValue) !== undefined) patch.default = booleanMode(defaultValue);
    if (booleanMode(forced) !== undefined) patch.forced = booleanMode(forced);
    onApply(patch);
    onClose();
  };

  return (
    <Modal labelledBy={titleId} onClose={onClose}>
      <div className="mhead">
        <h2 id={titleId}>Bulk edit subtitles</h2>
        
        <button className="x" type="button" aria-label="Close" onClick={onClose}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>
      <div className="mbody">
        <div className="confirm-text">
          Changes {count === total ? `all ${count}` : `${count} of ${total}`} tracks. Nothing is saved yet.
        </div>
        <div className="form bulkform">
          <Field label="Language (empty keeps current)" htmlFor="subs-bulk-lang" className="span2">
            <input
              id="subs-bulk-lang"
              className="inp"
              value={lang}
              onChange={(event) => setLang(event.target.value)}
              placeholder="e.g. eng"
              spellCheck={false}
            />
          </Field>
          <Field label="Origin (empty keeps current)" htmlFor="subs-bulk-origin" className="span2">
            <SuggestInput
              floating
              id="subs-bulk-origin"
              inputClassName="inp"
              value={origin}
              label="Origin (empty keeps current)"
              placeholder="Type to search, e.g. subs.ro or a release"
              options={origins}
              search={searchOrigins}
              isMatch={isOriginMatch}
              onChange={setOrigin}
              onPick={(option) => setOrigin(option.value)}
            />
          </Field>
          <Field label="Include in mux" htmlFor="subs-bulk-enabled">
            <select
              id="subs-bulk-enabled"
              className="inp"
              value={enabled}
              onChange={(event) => setEnabled(event.target.value)}
            >
              <option value="keep">Keep current</option>
              <option value="on">Include</option>
              <option value="off">Exclude</option>
            </select>
          </Field>
          <Field label="SDH" htmlFor="subs-bulk-sdh">
            <select
              id="subs-bulk-sdh"
              className="inp"
              value={sdh}
              onChange={(event) => setSdh(event.target.value)}
            >
              <option value="keep">Keep current</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </Field>
          <Field label="Default" htmlFor="subs-bulk-default">
            <select
              id="subs-bulk-default"
              className="inp"
              value={defaultValue}
              onChange={(event) => setDefaultValue(event.target.value)}
            >
              <option value="keep">Keep current</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </Field>
          <Field label="Forced" htmlFor="subs-bulk-forced">
            <select
              id="subs-bulk-forced"
              className="inp"
              value={forced}
              onChange={(event) => setForced(event.target.value)}
            >
              <option value="keep">Keep current</option>
              <option value="on">On</option>
              <option value="off">Off</option>
            </select>
          </Field>
        </div>
        <div className="mfoot">
          <div className="spacer" />
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!hasChange || count === 0} onClick={apply}>
            Apply to {count} tracks
          </Button>
        </div>
      </div>
    </Modal>
  );
}
