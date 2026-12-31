import { memo } from "react";
import type { Film } from "../../data/types";
import {
  actualRate,
  batchStage,
  isBitrateFilm,
  parseRate,
  predictRate,
  rateChanged,
  rateDoubt,
  rateEditable,
  recommendedCrf,
  savedRate,
} from "../../lib/batch";
import { cx } from "../../lib/cx";
import { formatDecimal, formatThousands } from "../../lib/film-mapping/format";
import { Icon } from "../Icon";
import { BatchPoints } from "./BatchPoints";

export const BATCH_COLUMNS = 13;

/** Above this share of the source an encode saves little. */
const SOURCE_SHARE_LIMIT = 75;

interface BatchRowProps {
  film: Film;
  /** Short name under the series heading; undefined for a film on its own. */
  episode: string | undefined;
  /** Typed value; undefined shows the one in film.json. */
  draft: string | undefined;
  selected: boolean;
  active: boolean;
  expanded: boolean;
  queuePlace: string;
  // Every handler takes the film id, so the same functions serve all rows.
  onFocusRow: (filmId: string) => void;
  onToggle: (filmId: string, on: boolean, range: boolean) => void;
  onExpand: (filmId: string) => void;
  onRate: (filmId: string, text: string) => void;
  onOpenFilm: (filmId: string) => void;
  onQueueTests: (filmId: string) => void;
}

const NONE = <span className="batch-none">—</span>;

function savedLabel(film: Film) {
  const value = Number(savedRate(film));
  if (!value) return NONE;
  return isBitrateFilm(film) ? formatThousands(value) : formatDecimal(value);
}

export const BatchRow = memo(function BatchRow({
  film,
  episode,
  draft,
  selected,
  active,
  expanded,
  queuePlace,
  onFocusRow,
  onToggle,
  onExpand,
  onRate,
  onOpenFilm,
  onQueueTests,
}: BatchRowProps) {
  const { id } = film;
  const text = draft ?? savedRate(film);
  const bitrate = isBitrateFilm(film);
  const editable = rateEditable(film);
  const invalid = editable && parseRate(film, text) === null;
  const doubt = editable && draft === undefined ? rateDoubt(film) : null;
  // A finished film shows what came out, until another rate is typed.
  const actual = draft === undefined ? actualRate(film) : null;
  const prediction = actual ?? predictRate(film, text);
  const recommended = recommendedCrf(film);
  const stage = batchStage(film);
  // One tab stop per table: the controls of the current row.
  const tabIndex = active ? 0 : -1;

  return (
    <>
      <tr
        className={cx("batch-row", selected && "is-selected", episode !== undefined && "in-series")}
        data-film={id}
        tabIndex={tabIndex}
        onFocus={() => {
          if (!active) onFocusRow(id);
        }}
      >
        <td className="batch-check">
          <input
            type="checkbox"
            checked={selected}
            tabIndex={tabIndex}
            aria-label={`Select ${film.title}`}
            onChange={(event) =>
              onToggle(id, event.target.checked, (event.nativeEvent as MouseEvent).shiftKey === true)
            }
          />
        </td>
        <td className="batch-film">
          <button
            type="button"
            className="batch-title"
            tabIndex={tabIndex}
            title={`Open ${film.release ?? film.title}`}
            onClick={() => onOpenFilm(id)}
          >
            {episode ?? film.title}
          </button>
        </td>
        <td>
          <span className="batch-stage" data-tone={stage.tone}>
            {stage.label}
          </span>
        </td>
        <td className="batch-crfs">
          {film.crfModel ? (
            film.crfModel.points.map((point) => formatDecimal(point.crf)).join("  ")
          ) : editable && !bitrate && !film.jobPhase ? (
            <button type="button" className="batch-link" tabIndex={tabIndex} onClick={() => onQueueTests(id)}>
              Queue tests
            </button>
          ) : (
            NONE
          )}
        </td>
        <td className="num">{recommended === null ? NONE : formatDecimal(recommended, 1)}</td>
        <td className="num batch-ratecell">
          {editable ? (
            <input
              className={cx("batch-rate", draft !== undefined && rateChanged(film, draft) && "is-changed")}
              value={text}
              tabIndex={tabIndex}
              inputMode="decimal"
              spellCheck={false}
              autoComplete="off"
              aria-label={`${bitrate ? "Bitrate (kb/s)" : "CRF"} for ${film.title}`}
              aria-invalid={invalid}
              title={
                !invalid
                  ? (doubt ?? undefined)
                  : bitrate
                    ? "Enter kb/s as a whole number, 100 or more."
                    : "Enter a CRF between 0 and 51."
              }
              onChange={(event) => onRate(id, event.target.value)}
            />
          ) : (
            savedLabel(film)
          )}
        </td>
        <td className="num" title={actual ? "Of the finished encode" : prediction ? "Predicted by the tests" : undefined}>
          {prediction ? `${actual ? "" : "~"}${formatThousands(prediction.kbps)}` : NONE}
        </td>
        <td
          className="num"
          data-tone={(prediction?.pctOfSource ?? 0) > SOURCE_SHARE_LIMIT ? "warn" : undefined}
        >
          {prediction?.pctOfSource ? `${Math.round(prediction.pctOfSource)}%` : NONE}
        </td>
        <td className="num">{prediction?.ratio ? prediction.ratio.toFixed(2) : NONE}</td>
        <td className="num">{prediction?.vmaf ? prediction.vmaf.toFixed(1) : NONE}</td>
        <td className="num">{prediction?.low5 ? prediction.low5.toFixed(1) : NONE}</td>
        <td className="num">{queuePlace || NONE}</td>
        <td className="batch-expand">
          <button
            type="button"
            className="row-expander"
            tabIndex={tabIndex}
            aria-expanded={expanded}
            aria-label={`${expanded ? "Hide" : "Show"} test results of ${film.title}`}
            onClick={() => onExpand(id)}
          >
            <Icon name="chevron" size={14} strokeWidth={2} />
          </button>
        </td>
      </tr>
      {expanded ? (
        <tr className="batch-detail">
          <td colSpan={BATCH_COLUMNS}>
            <BatchPoints film={film} text={text} editable={editable} onPick={(crf) => onRate(id, crf)} />
          </td>
        </tr>
      ) : null}
    </>
  );
});
