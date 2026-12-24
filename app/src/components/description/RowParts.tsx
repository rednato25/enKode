import type { ButtonHTMLAttributes } from "react";
import { resetRow, updateRow, type DescriptionRow, type RowKind } from "../../lib/description";
import type { RowWarning } from "../../lib/descriptionHints";
import type { DescriptionSession } from "../../lib/descriptionSession";
import { Icon, type IconName } from "../Icon";

export type RemoveRow = (kind: RowKind, row: DescriptionRow, name: string) => void;

export function RowGrip({ label, ...props }: { label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className="dgrip"
      aria-label={`Move ${label}`}
      title="Drag to reorder, or press the up and down arrows (Alt+arrows anywhere in the row)"
      {...props}
    >
      <Icon name="grip" size={13} />
    </button>
  );
}

export function RowButton({
  icon,
  label,
  ...props
}: { icon: IconName; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className="diconbtn" aria-label={label} title={label} {...props}>
      <Icon name={icon} size={icon === "close" ? 10 : 14} />
    </button>
  );
}

interface RowButtonsProps {
  kind: RowKind;
  row: DescriptionRow;
  /** Names the row in the button labels. */
  name: string;
  edited: boolean;
  own: boolean;
  session: DescriptionSession;
  onRemove: RemoveRow;
}

/** Reset, then hide (generated rows) or remove (own rows). */
export function RowButtons({ kind, row, name, edited, own, session, onRemove }: RowButtonsProps) {
  return (
    <span className="dbuttons">
      {edited && !row.hidden ? (
        <RowButton
          icon="undo"
          label={`Reset ${name} to the generated text`}
          onClick={() => session.edit((draft) => resetRow(draft, kind, row.uid))}
        />
      ) : null}
      {own ? (
        <RowButton icon="close" label={`Remove ${name}`} onClick={() => onRemove(kind, row, name)} />
      ) : (
        <RowButton
          icon={row.hidden ? "eyeOff" : "eye"}
          label={row.hidden ? `Show ${name} in the description` : `Leave ${name} out of the description`}
          aria-pressed={row.hidden}
          onClick={() => session.edit((draft) => updateRow(draft, kind, row.uid, { hidden: !row.hidden }))}
        />
      )}
    </span>
  );
}

export function RowWarnings({
  items,
  onFix,
}: {
  items: RowWarning[] | undefined;
  onFix?: (patch: Record<string, string>) => void;
}) {
  if (!items?.length) return null;
  return (
    <div className="dwarn">
      {items.map((item) => (
        <span key={item.message}>
          {item.message}
          {item.fix && onFix ? (
            <button type="button" className="linkbtn" onClick={() => onFix(item.fix!.patch)}>
              {item.fix.label}
            </button>
          ) : null}
        </span>
      ))}
    </div>
  );
}
