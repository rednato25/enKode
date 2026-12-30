import { useCallback, useRef, useState, type ClipboardEvent } from "react";
import {
  addLinks,
  clean,
  editedFields,
  insertRow,
  isLink,
  isOwn,
  linksFromText,
  moveRow,
  newComp,
  updateRow,
  type CompRow,
} from "../../lib/description";
import type { RowWarning } from "../../lib/descriptionHints";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { cx } from "../../lib/cx";
import { openExternal } from "../../lib/openExternal";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { RowButton, RowButtons, RowGrip, RowWarnings, type RemoveRow } from "./RowParts";
import { SuggestInput, type Suggestion } from "./SuggestInput";
import { useRowOrder } from "./useRowOrder";

/** The usual comparisons; anything else can be typed. */
const TITLES: readonly Suggestion[] = ["Source vs Encode", "Blu-ray version comparison", "Audio comparison", "HDR comparison"].map((value) => ({ value }));

interface CompRowsProps {
  rows: CompRow[];
  warnings: Map<string, RowWarning[]>;
  session: DescriptionSession;
  onRemove: RemoveRow;
}

export function CompRows({ rows, warnings, session, onRemove }: CompRowsProps) {
  const [message, setMessage] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const onMove = useCallback(
    (uid: string, to: number) => session.edit((draft) => moveRow(draft, "comps", uid, to)),
    [session],
  );
  const { listRef, gripProps, rowProps } = useRowOrder(rows.map((row) => row.uid), onMove);

  const useText = (text: string): boolean => {
    const links = linksFromText(text);
    if (!links.length) return false;
    const before = session.getState().draft;
    session.edit((draft) => addLinks(draft, links));
    setMessage(session.getState().draft === before ? "That link is already here." : "");
    return true;
  };

  /** Select the first empty link field; add a row when there is none. */
  const focusEmpty = () => {
    if (!session.getState().draft?.comps.some((row) => !row.hidden && !clean(row.url))) {
      session.edit((draft) => insertRow(draft, "comps", newComp(draft)));
    }
    window.requestAnimationFrame(() => {
      const fields = [...(boxRef.current?.querySelectorAll<HTMLInputElement>(".durl") ?? [])];
      fields.find((field) => !field.value)?.focus();
    });
  };

  const pasteLink = async () => {
    let text = "";
    try {
      text = await navigator.clipboard.readText();
    } catch {
      setMessage("Press Ctrl+V to paste the link.");
      focusEmpty();
      return;
    }
    if (!useText(text)) {
      setMessage("The clipboard has no link. Copy it from slow.pics first.");
      focusEmpty();
    }
  };

  const onPaste = (event: ClipboardEvent<HTMLInputElement>, row: CompRow) => {
    const links = linksFromText(event.clipboardData.getData("text"));
    if (!links.length || (links.length === 1 && !links[0].title && clean(row.url))) return;
    event.preventDefault();
    const [first, ...rest] = links;
    session.edit((draft) => {
      const next = updateRow(draft, "comps", row.uid, {
        url: first.url,
        ...(first.title ? { title: first.title } : {}),
      });
      return addLinks(next, rest);
    });
    setMessage("");
  };

  return (
    <div ref={boxRef}>
      <div className="drows" ref={listRef}>
        {rows.map((row) => {
          const patch = (values: Partial<CompRow>) =>
            session.edit((draft) => updateRow(draft, "comps", row.uid, values));
          const name = row.title || "comparison";
          return (
            <div className={cx("drow", row.hidden && "is-hidden")} key={row.uid} {...rowProps(row.uid)}>
              <RowGrip label={name} {...gripProps(row.uid)} />
              {row.hidden ? (
                <span className="dhidden">{row.title || row.url || "Comparison"}</span>
              ) : (
                <div className="dfields dcomp">
                  <SuggestInput
                    label="Comparison title"
                    placeholder="Source vs Encode"
                    value={row.title}
                    onChange={(title) => patch({ title })}
                    options={TITLES}
                    onPick={(option) => patch({ title: option.value })}
                  />
                  <input
                    className="dinput durl"
                    value={row.url}
                    title={row.url}
                    aria-label={`Link for ${name}`}
                    aria-invalid={clean(row.url) !== "" && !isLink(row.url)}
                    placeholder="https://slow.pics/c/…"
                    spellCheck={false}
                    onChange={(event) => patch({ url: event.target.value })}
                    onPaste={(event) => onPaste(event, row)}
                  />
                  <RowButton
                    icon="external"
                    label={`Open ${name} in the browser`}
                    disabled={!isLink(row.url)}
                    onClick={() => void openExternal(clean(row.url))}
                  />
                </div>
              )}
              <RowButtons
                kind="comps"
                row={row}
                name={name}
                edited={editedFields("comps", row).length > 0}
                own={isOwn(row)}
                session={session}
                onRemove={onRemove}
              />
              <RowWarnings items={warnings.get(row.uid)} />
            </div>
          );
        })}
      </div>
      <div className="daddrow">
        <Button size="sm" icon={<Icon name="paste" size={13} />} onClick={() => void pasteLink()}>
          Paste link
        </Button>
        <span className="dhint" role="status">
          {message || "slow.pics links from VSView appear here on their own."}
        </span>
      </div>
    </div>
  );
}
