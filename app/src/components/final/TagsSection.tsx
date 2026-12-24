import { useEffect, useState } from "react";
import type { Film } from "../../data/types";
import { useEditorRegistration } from "../../lib/editorGuard";
import { finalTagActionPlan, type FinalTagSaving } from "../../lib/tagActions";
import { filmTags, tagErrors, tagPairs, type TagIds } from "../../lib/tagForm";
import { loadTagSelection, saveTagSelection, type TagSelection } from "../../lib/tagSelection";
import { Button } from "../Button";
import { TagFields } from "../tags/TagFields";

interface TagsSectionProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  apiKey: string;
  tvdbApiKey: string;
  onSave: (pairs: string[]) => Promise<boolean>;
  onApply: () => void;
}

export function TagsSection({ film, busy, blockedReason, apiKey, tvdbApiKey, onSave, onApply }: TagsSectionProps) {
  const saved = filmTags(film);
  // null: follow the film. Edits stay when the film is read again.
  const [edit, setEdit] = useState<TagIds | null>(null);
  const [selection, setSelection] = useState<TagSelection | null>(() => loadTagSelection(film.id));
  const [saving, setSaving] = useState<FinalTagSaving>(null);
  const [applyAfterSave, setApplyAfterSave] = useState(false);
  const value = edit ?? saved;
  const errors = tagErrors(value).length > 0;
  const pairs = tagPairs(saved, value);
  const dirty = pairs.length > 0 || errors;
  const canSave = !busy && pairs.length > 0 && !errors;
  const hasFinal = Boolean(film.hasFinal);
  const hasTags = Boolean(value.imdb.trim() && value.tmdb.trim());
  const plan = finalTagActionPlan({
    hasFinal,
    hasTags,
    dirty,
    errors,
    canSave,
    busy,
    saving: applyAfterSave ? "saveApply" : saving,
    blockedReason,
  });

  const save = async (next: TagIds, apply: boolean): Promise<boolean> => {
    if (saving || applyAfterSave || busy || tagErrors(next).length) return false;
    setSaving(apply ? "saveApply" : "save");
    try {
      const ok = await onSave(tagPairs(saved, next));
      if (ok && apply) setApplyAfterSave(true);
      return ok;
    } finally {
      setSaving(null);
    }
  };

  // `film tags` reads the saved IDs, so it waits until the film shows them and the save is done.
  useEffect(() => {
    if (!applyAfterSave || saving || busy || blockedReason || pairs.length > 0 || errors) return;
    setApplyAfterSave(false);
    setEdit(null);
    if (hasFinal && hasTags) onApply();
  }, [applyAfterSave, saving, busy, blockedReason, pairs.length, errors, hasFinal, hasTags, onApply]);

  useEditorRegistration({
    dirty,
    canSave,
    label: "Tags",
    save: () => save(value, false),
    discard: () => setEdit(null),
  });

  const pick = (next: TagSelection) => {
    const ids = { imdb: next.imdb, tmdb: next.tmdb, tvdb: next.tvdb };
    setSelection(next);
    saveTagSelection(next);
    setEdit(ids);
    if (!tagPairs(saved, ids).length && !hasFinal) return;
    void save(ids, hasFinal && !blockedReason && Boolean(ids.imdb && ids.tmdb));
  };

  return (
    <>
      <TagFields
        film={film}
        idPrefix="final-tags"
        value={value}
        selection={selection}
        apiKey={apiKey}
        tvdbApiKey={tvdbApiKey}
        disabled={busy}
        applyLabel={hasFinal && !blockedReason ? "Save and apply" : "Save IDs"}
        onChange={setEdit}
        onPick={pick}
      />
      <div className="tagactions">
        <Button
          size="sm"
          disabled={plan.primary.disabled}
          title={plan.primary.reason ?? (plan.primary.kind === "save" ? "Save the IDs to film.json" : "film tags: write the IDs into the final MKV")}
          onClick={() => {
            if (plan.primary.kind === "apply") onApply();
            else void save(value, plan.primary.kind === "saveApply");
          }}
        >
          {plan.primary.label}
        </Button>
        {plan.saveOnly ? (
          <Button size="sm" variant="ghost" disabled={plan.saveOnly.disabled || busy || saving !== null} title="Leave the final MKV as it is" onClick={() => void save(value, false)}>
            Save IDs only
          </Button>
        ) : null}
        {dirty && !saving && !applyAfterSave ? (
          <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
            Discard
          </Button>
        ) : null}
        <span className="dhint">{plan.note}</span>
      </div>
    </>
  );
}
