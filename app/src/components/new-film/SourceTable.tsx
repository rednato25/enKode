import { memo, type KeyboardEvent } from "react";
import { cx } from "../../lib/cx";
import {
  dottedTitle,
  parseEpisode,
  parseSeason,
  rowName,
  type NameProblem,
} from "../../lib/releaseName";
import { Icon } from "../Icon";
import { TitleMatchLine } from "./TitleMatch";
import type { FormRow, NameRowsController } from "./useNameRows";

export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;

export function ProblemList({ problems }: { problems: NameProblem[] }) {
  return problems.map((problem) => (
    <span key={problem.text} data-tone={problem.blocking ? "bad" : "warn"}>
      {problem.text}
    </span>
  ));
}

interface SourceRowProps {
  row: FormRow;
  index: number;
  last: boolean;
  /** Problems joined into a key, so an unchanged row does not render again. */
  problems: NameProblem[];
  problemKey: string;
  onPart: NameRowsController["setPart"];
  onMove: NameRowsController["move"];
  onRemove: NameRowsController["remove"];
  onPick: NameRowsController["setPick"];
  /** Must keep its identity. */
  onChoose: (src: string) => void;
}

const SourceRow = memo(
  function SourceRow({ row, index, last, problems, onPart, onMove, onRemove, onPick, onChoose }: SourceRowProps) {
    const { src, reading } = row;
    const file = fileName(src);
    const disabled = row.error !== null;
    const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
      if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
      event.preventDefault();
      onMove(src, event.key === "ArrowUp" ? -1 : 1);
    };
    const input = (key: "title" | "year" | "season" | "episode", label: string, normalize: (text: string) => string) => (
      <input
        className="inp"
        value={row[key]}
        disabled={disabled}
        aria-label={`${label} of ${file}`}
        placeholder={reading && !row[key] ? "…" : undefined}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onPart(src, key, key === "title" ? dottedTitle(event.target.value) : event.target.value)}
        onBlur={() => {
          const value = normalize(row[key]);
          if (value !== row[key]) onPart(src, key, value);
        }}
      />
    );
    return (
      <li className={cx("nf-row", disabled && "is-bad")} onKeyDown={onKeyDown}>
        <span className="nf-index">{index + 1}</span>
        <span className="nf-file" title={src}>
          {file}
        </span>
        {input("title", "Title", (text) => text.replace(/[. ]+$/, ""))}
        {input("year", "Year", (text) => text.trim())}
        {input("season", "Season", (text) => parseSeason(text) ?? text)}
        {input("episode", "Episode", (text) => parseEpisode(text) ?? text)}
        <span className="nf-tools">
          <button type="button" aria-label={`Move ${file} up`} title="Move up (Alt+Up)" disabled={index === 0} onClick={() => onMove(src, -1)}>
            <Icon name="arrowUp" size={13} />
          </button>
          <button type="button" aria-label={`Move ${file} down`} title="Move down (Alt+Down)" disabled={last} onClick={() => onMove(src, 1)}>
            <Icon name="arrowDown" size={13} />
          </button>
          <button type="button" aria-label={`Remove ${file}`} title="Remove" onClick={() => onRemove(src)}>
            <Icon name="close" size={11} strokeWidth={1.6} />
          </button>
        </span>
        <span className="nf-name">
          {reading ? <span>Reading the file…</span> : disabled ? null : <code>{rowName(row)}</code>}
          <ProblemList problems={problems} />
          <TitleMatchLine row={row} file={file} onPick={onPick} onChoose={onChoose} />
        </span>
      </li>
    );
  },
  (before, after) =>
    before.row === after.row &&
    before.index === after.index &&
    before.last === after.last &&
    before.problemKey === after.problemKey,
);

interface SourceTableProps {
  names: NameRowsController;
  problems: NameProblem[][];
  onChoose: (src: string) => void;
}

/** Several files: one line per film with its name parts, and the resulting name below. */
export function SourceTable({ names, problems, onChoose }: SourceTableProps) {
  return (
    <div className="nf-table">
      <div className="nf-row nf-head" aria-hidden="true">
        <span />
        <span>File</span>
        <span>Title</span>
        <span>Year</span>
        <span>Season</span>
        <span>Episode</span>
        <span />
      </div>
      <ol className="nf-rows" aria-label="Films to create, in order">
        {names.rows.map((row, index) => (
          <SourceRow
            key={row.src}
            row={row}
            index={index}
            last={index === names.rows.length - 1}
            problems={problems[index]}
            problemKey={problems[index].map((problem) => problem.text).join("|")}
            onPart={names.setPart}
            onMove={names.move}
            onRemove={names.remove}
            onPick={names.setPick}
            onChoose={onChoose}
          />
        ))}
      </ol>
    </div>
  );
}
