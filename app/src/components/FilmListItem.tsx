import { memo, type MouseEvent } from "react";
import { cx } from "../lib/cx";
import type { StageTone } from "../lib/filmStage";

export interface FilmListItemProps {
  filmId: string;
  /** Title, or the episode name inside a series. */
  name: string;
  year: string;
  /** Everything the row leaves out. */
  tooltip: string;
  label: string;
  tone: StageTone;
  percent: number | null;
  /** One line, for finished films. */
  compact: boolean;
  inSeries: boolean;
  active: boolean;
  picked: boolean;
  dirty: boolean;
  onActivate: (filmId: string, event: MouseEvent) => void;
}

/** A film in the sidebar. Only plain values, so a progress tick redraws one row. */
export const FilmListItem = memo(function FilmListItem({
  filmId,
  name,
  year,
  tooltip,
  label,
  tone,
  percent,
  compact,
  inSeries,
  active,
  picked,
  dirty,
  onActivate,
}: FilmListItemProps) {
  return (
    <button
      type="button"
      className={cx("film", compact && "compact", inSeries && "episode", active && "active", picked && "picked")}
      data-film={filmId}
      aria-current={active ? "true" : undefined}
      aria-pressed={picked ? true : undefined}
      title={tooltip}
      onClick={(event) => onActivate(filmId, event)}
    >
      <span className="f-top">
        <span className="f-title">{name}</span>
        {year ? <span className="f-year">{year}</span> : null}
        {dirty ? (
          <span className="f-dirty" title="Unsaved changes">
            <span className="sr-only">Unsaved changes. </span>
          </span>
        ) : null}
      </span>
      {label ? <span className={cx("f-status", tone)}>{label}</span> : null}
      {percent !== null ? (
        <span className="f-line" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </span>
      ) : null}
    </button>
  );
});
