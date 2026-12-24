import { filmLabel } from "../../lib/series";
import { Fragment, memo } from "react";
import { CLEANUP_KINDS, cleanupReason, formatBytes, type StorageRow } from "../../lib/storage";
import { Icon } from "../Icon";

interface StorageFilmRowProps {
  row: StorageRow;
  cleanup: boolean;
  checked: boolean;
  open: boolean;
  onCheck: (dir: string, checked: boolean) => void;
  onToggle: (dir: string) => void;
}

const kindLabel = (kind: string) => CLEANUP_KINDS.find((item) => item.kind === kind)?.label ?? kind;

export const StorageFilmRow = memo(function StorageFilmRow({
  row,
  cleanup,
  checked,
  open,
  onCheck,
  onToggle,
}: StorageFilmRowProps) {
  const { film, dir, sizes, plan } = row;
  const free = plan?.eligible ? plan.total : 0;
  const size = (bytes: number | undefined) => (sizes ? formatBytes(bytes ?? 0) : "");
  const title = `${filmLabel(film)}${film.year ? ` (${film.year})` : ""}`;
  return (
    <Fragment>
      <tr className={sizes ? undefined : "measuring"}>
        {cleanup ? (
          <td>
            <input
              type="checkbox"
              checked={checked}
              disabled={!free}
              aria-label={`Clean up ${title}`}
              onChange={(event) => onCheck(dir, event.target.checked)}
            />
          </td>
        ) : null}
        <td className="storagefilm">
          <span title={film.release}>{title}</span>
          {sizes?.error ? <small className="bad">{sizes.error}</small> : null}
          {cleanup && plan && !free ? <small>{cleanupReason(plan)}</small> : null}
        </td>
        <td>{size(sizes?.finalBytes)}</td>
        <td>{size(sizes?.videoBytes)}</td>
        <td>{size(sizes?.testBytes)}</td>
        <td>{size(sizes?.oldBytes)}</td>
        <td>{size((sizes?.audioBytes ?? 0) + (sizes?.otherBytes ?? 0))}</td>
        <td className="storagetotal">{size(sizes?.totalBytes)}</td>
        {cleanup ? (
          <td>
            {free ? (
              <button
                type="button"
                className="storagefree"
                aria-expanded={open}
                aria-label={`${open ? "Hide" : "Show"} the files of ${title}`}
                onClick={() => onToggle(dir)}
              >
                {formatBytes(free)}
                <Icon name="chevron" size={12} />
              </button>
            ) : plan ? (
              "—"
            ) : null}
          </td>
        ) : null}
      </tr>
      {open && plan ? (
        <tr className="storagefiles">
          <td />
          <td colSpan={8}>
            <ul>
              {plan.items.map((item) => (
                <li key={item.path}>
                  <span>{item.path}</span>
                  <small>{kindLabel(item.kind)}</small>
                  <b>{formatBytes(item.size)}</b>
                </li>
              ))}
            </ul>
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
});
