import type { Film } from "../../data/types";
import { imdbUrl, openExternal, tmdbUrl, tvdbUrl } from "../../lib/openExternal";
import { TAG_FIELDS, tagErrors, type TagIds } from "../../lib/tagForm";
import { selectionMatchesTags, type TagSelection } from "../../lib/tagSelection";
import { Field } from "../Field";
import { Icon } from "../Icon";
import { TagSearchButton } from "../TagSearchButton";

const LINK = { imdb: imdbUrl, tmdb: tmdbUrl, tvdb: tvdbUrl };

interface TagFieldsProps {
  film: Film;
  idPrefix: string;
  value: TagIds;
  selection: TagSelection | null;
  apiKey: string;
  tvdbApiKey: string;
  disabled: boolean;
  /** What picking a search result does, for example "Save and apply". */
  applyLabel: string;
  onChange: (next: TagIds) => void;
  onPick: (selection: TagSelection) => void;
}

/** The one editor of the IDs. Each field opens its page; Search fills all three. */
export function TagFields({ film, idPrefix, value, selection, apiKey, tvdbApiKey, disabled, applyLabel, onChange, onPick }: TagFieldsProps) {
  const match = selectionMatchesTags(selection, value) ? selection.result : null;
  return (
    <>
      <div className="tagrow">
        {TAG_FIELDS.map(({ key, label, placeholder }) => {
          const url = LINK[key](value[key]);
          return (
            <Field key={key} label={label} htmlFor={`${idPrefix}-${key}`}>
              <span className="taginput">
                <input
                  id={`${idPrefix}-${key}`}
                  className="inp"
                  value={value[key]}
                  placeholder={placeholder}
                  spellCheck={false}
                  onChange={(event) => onChange({ ...value, [key]: event.target.value })}
                />
                <button type="button" className="diconbtn" disabled={!url} aria-label={`Open the ${label} page`} title={url ?? `No valid ${label} ID`} onClick={() => url && void openExternal(url)}>
                  <Icon name="external" size={13} />
                </button>
              </span>
            </Field>
          );
        })}
        <TagSearchButton film={film} apiKey={apiKey} tvdbApiKey={tvdbApiKey} existing={value} disabled={disabled} applyLabel={applyLabel} onApply={onPick} />
      </div>
      {match ? (
        <p className="dhint">
          {match.title} {match.year ? `(${match.year})` : ""}
          {match.originalTitle && match.originalTitle.toLowerCase() !== match.title.toLowerCase() ? `, ${match.originalTitle}` : ""}
        </p>
      ) : null}
      {tagErrors(value).map((error) => (
        <div className="video-error" key={error} role="alert">
          {error}
        </div>
      ))}
    </>
  );
}
