import { memo, useCallback, useMemo, useState } from "react";
import {
  editedFields,
  formatProvides,
  insertRow,
  isOwn,
  moveRow,
  newSource,
  parseProvides,
  PROVIDES,
  sourceGroup,
  sourceName,
  toggleProvides,
  updateRow,
  type DescriptionMemory,
  type SourceRow,
} from "../../lib/description";
import type { RowWarning } from "../../lib/descriptionHints";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { cx } from "../../lib/cx";
import { RowButtons, RowGrip, RowWarnings, type RemoveRow } from "./RowParts";
import { SuggestInput, type Suggestion } from "./SuggestInput";
import { useRowOrder } from "./useRowOrder";

interface SourceRowsProps {
  rows: SourceRow[];
  warnings: Map<string, RowWarning[]>;
  memory: DescriptionMemory | undefined;
  session: DescriptionSession;
  onRemove: RemoveRow;
}

export function SourceRows({ rows, warnings, memory, session, onRemove }: SourceRowsProps) {
  const [query, setQuery] = useState("");
  const uids = rows.map((row) => row.uid);
  const onMove = useCallback(
    (uid: string, to: number) => session.edit((draft) => moveRow(draft, "sources", uid, to)),
    [session],
  );
  const { listRef, gripProps, rowProps } = useRowOrder(uids, onMove);
  const credits = useMemo<Suggestion[]>(
    () => (memory?.credits ?? []).map((item) => ({ value: item.value })),
    [memory],
  );
  const names = useMemo<Suggestion[]>(() => {
    const used = new Set(rows.map((row) => row.name.trim().toLowerCase()));
    return (memory?.names ?? [])
      .filter((item) => !used.has(item.value.toLowerCase()))
      .map((item) => ({
        value: item.value,
        detail: [item.provides, item.credit].filter(Boolean).join(" · "),
      }));
  }, [memory, rows]);

  const add = (text: string) => {
    const known = memory?.names.find((item) => item.value === text);
    const values = known
      ? { name: known.value, provides: known.provides ?? "", credit: known.credit ?? "" }
      : { name: sourceName(text), provides: "Subtitles", credit: sourceGroup(text) };
    session.edit((draft) => insertRow(draft, "sources", newSource(draft, values)));
    setQuery("");
  };

  let number = 0;
  return (
    <>
      <div className="drows" ref={listRef}>
        {rows.map((row) => {
          if (!row.hidden) number += 1;
          return (
            <div
              className={cx("drow", row.hidden && "is-hidden")}
              key={row.uid}
              {...rowProps(row.uid)}
            >
              <RowGrip label={`source ${row.name || "without a name"}`} {...gripProps(row.uid)} />
              <span className="dnum">{row.hidden ? "" : number}</span>
              <SourceFields row={row} credits={credits} session={session} />
              <RowButtons
                kind="sources"
                row={row}
                name={row.name || "source"}
                edited={editedFields("sources", row).length > 0}
                own={isOwn(row)}
                session={session}
                onRemove={onRemove}
              />
              <RowWarnings
                items={warnings.get(row.uid)}
                onFix={(patch) => session.edit((draft) => updateRow(draft, "sources", row.uid, patch))}
              />
            </div>
          );
        })}
      </div>
      <SuggestInput
        className="dadd"
        label="Add source"
        placeholder="Add source: pick one used before, or type a name and press Enter"
        value={query}
        onChange={setQuery}
        options={names}
        onPick={(option) => add(option.value)}
        onSubmit={add}
      />
    </>
  );
}

const SourceFields = memo(function SourceFields({
  row,
  credits,
  session,
}: {
  row: SourceRow;
  credits: Suggestion[];
  session: DescriptionSession;
}) {
  const { known, other } = parseProvides(row.provides);
  const [typedOther, setTypedOther] = useState<string | null>(null);
  const patch = (values: Partial<SourceRow>) =>
    session.edit((draft) => updateRow(draft, "sources", row.uid, values));

  if (row.hidden) {
    return (
      <span className="dhidden" title={row.name}>
        {row.name || "Source without a name"}
      </span>
    );
  }
  return (
    <div className="dfields">
      <input
        className="dinput dname"
        value={row.name}
        title={row.name}
        aria-label="Release name"
        placeholder="Release name, site or person"
        spellCheck={false}
        onChange={(event) => patch({ name: event.target.value })}
        onPaste={(event) => {
          const text = event.clipboardData.getData("text");
          const name = sourceName(text);
          if (name === text.trim()) return;
          event.preventDefault();
          patch({ name, ...(row.credit ? {} : { credit: sourceGroup(text) }) });
        }}
      />
      <div className="dprovides" role="group" aria-label="Provides">
        {PROVIDES.map((item) => (
          <button
            key={item}
            type="button"
            className="dchip"
            aria-pressed={known.includes(item)}
            onClick={() => patch({ provides: toggleProvides(row.provides, item) })}
          >
            {item}
          </button>
        ))}
        <input
          className="dinput dother"
          value={typedOther ?? other}
          aria-label="Provides, other"
          placeholder="other"
          spellCheck={false}
          onFocus={() => setTypedOther(other)}
          onBlur={() => setTypedOther(null)}
          onChange={(event) => {
            setTypedOther(event.target.value);
            patch({ provides: formatProvides(known, event.target.value) });
          }}
        />
        <span className="dcredit">
          <span aria-hidden="true">thanks</span>
          <SuggestInput
            label="Credit"
            placeholder="who"
            value={row.credit}
            onChange={(credit) => patch({ credit })}
            options={credits}
            onPick={(option) => patch({ credit: option.value })}
          />
        </span>
      </div>
    </div>
  );
});
