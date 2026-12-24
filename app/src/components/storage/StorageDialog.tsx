import { useCallback, useId, useMemo, useState } from "react";
import type { Film } from "../../data/types";
import { errorText } from "../../lib/errors";
import {
  CLEANUP_KINDS,
  chosenCleanup,
  cleanupSummary,
  formatBytes,
  sumSizes,
  type CleanupKind,
  type CleanupPlan,
  type CleanupResult,
} from "../../lib/storage";
import { useStorage } from "../../lib/useStorage";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { Modal } from "../Modal";
import { StorageFilmRow } from "./StorageFilmRow";

interface StorageDialogProps {
  films: readonly Film[];
  python: string;
  filmPy: string;
  /** The engine has `film cleanup`; without it the dialog only shows sizes. */
  cleanup: boolean;
  onChanged: () => void;
  onClose: () => void;
}

function toggled<T>(set: ReadonlySet<T>, value: T, on: boolean): ReadonlySet<T> {
  const next = new Set(set);
  if (on) next.add(value);
  else next.delete(value);
  return next;
}

export function StorageDialog({ films, python, filmPy, cleanup, onChanged, onClose }: StorageDialogProps) {
  const titleId = useId();
  const { rows, planning, error, apply, reload } = useStorage({ films, python, filmPy, cleanup });
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [kinds, setKinds] = useState<ReadonlySet<CleanupKind>>(new Set());
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  /** The list being confirmed. It is frozen, so a refresh cannot change it. */
  const [confirming, setConfirming] = useState<CleanupPlan[] | null>(null);
  const [recycle, setRecycle] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [results, setResults] = useState<CleanupResult[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const cleanable = rows.filter((row) => row.plan?.eligible && row.plan.total > 0);
  const chosen = useMemo(() => chosenCleanup(rows, picked, kinds), [rows, picked, kinds]);
  const measured = rows.filter((row) => row.sizes).length;
  const total = rows.reduce((sum, row) => sum + (row.sizes?.totalBytes ?? 0), 0);
  const kindTotal = (kind: CleanupKind) =>
    sumSizes(
      cleanable
        .filter((row) => !picked.size || picked.has(row.dir))
        .flatMap((row) => row.plan!.items.filter((item) => item.kind === kind)),
    );

  const check = useCallback((dir: string, on: boolean) => setPicked((current) => toggled(current, dir, on)), []);
  const toggle = useCallback((dir: string) => setOpen((current) => toggled(current, dir, !current.has(dir))), []);

  const run = async () => {
    if (!confirming || deleting) return;
    setDeleting(true);
    setFailure(null);
    try {
      setResults(await apply(confirming, recycle));
      setConfirming(null);
      setPicked(new Set());
      setKinds(new Set());
      onChanged();
    } catch (caught) {
      setFailure(errorText(caught));
    } finally {
      setDeleting(false);
    }
  };
  const close = () => {
    if (!deleting) onClose();
  };

  return (
    <Modal labelledBy={titleId} onClose={confirming && !deleting ? () => setConfirming(null) : close} className="storage">
      <div className="mhead">
        <h2 id={titleId}>{confirming ? `Delete ${cleanupSummary(confirming)}?` : "Storage"}</h2>
        {confirming ? null : (
          <span className="hint" role="status">
            {measured < rows.length
              ? `Measuring ${measured} of ${rows.length} films`
              : `${rows.length} film${rows.length === 1 ? "" : "s"}, ${formatBytes(total)}`}
          </span>
        )}
        <button className="x" type="button" aria-label="Close" disabled={deleting} onClick={close}>
          <Icon name="close" size={15} strokeWidth={2} />
        </button>
      </div>

      {confirming ? (
        <div className="mbody">
          <p className="storagenote">These files are deleted, nothing else. The final MKV of every film stays.</p>
          <div className="storageconfirm">
            {confirming.map((plan) => (
              <section key={plan.dir}>
                <h3>
                  {plan.folder}
                  <b>{formatBytes(plan.total)}</b>
                </h3>
                <ul>
                  {plan.items.map((item) => (
                    <li key={item.path}>
                      <span>{item.path}</span>
                      <b>{formatBytes(item.size)}</b>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
          {failure ? (
            <div className="video-error" role="alert">
              {failure}
            </div>
          ) : null}
          <div className="mfoot">
            <label className="check">
              <input
                type="checkbox"
                checked={recycle}
                disabled={deleting}
                onChange={(event) => setRecycle(event.target.checked)}
              />
              Move to the Recycle Bin (space is free only after you empty it)
            </label>
            <div className="spacer" />
            <Button variant="ghost" disabled={deleting} onClick={() => setConfirming(null)}>
              Back
            </Button>
            <Button variant="danger" disabled={deleting} onClick={() => void run()}>
              {deleting ? "Deleting…" : `${recycle ? "Recycle" : "Delete"} ${cleanupSummary(confirming)}`}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mbody">
          {results ? <CleanupReport results={results} /> : null}
          {error ? (
            <div className="storagenote bad" role="alert">
              {error}{" "}
              <button type="button" className="linkbutton" onClick={reload}>
                Try again
              </button>
            </div>
          ) : null}
          {cleanup ? (
            <fieldset className="storagekinds">
              <legend>What to delete</legend>
              {CLEANUP_KINDS.map(({ kind, label, hint }) => {
                const size = kindTotal(kind);
                return (
                  <label className="check" key={kind} title={hint}>
                    <input
                      type="checkbox"
                      checked={kinds.has(kind)}
                      disabled={!size}
                      onChange={(event) => setKinds((current) => toggled(current, kind, event.target.checked))}
                    />
                    {label} <b>{formatBytes(size)}</b>
                  </label>
                );
              })}
            </fieldset>
          ) : (
            <p className="storagenote">Sizes only. Cleaning up needs a newer engine: run film deploy.</p>
          )}
          <div className="storagewrap">
            <table className="storagetable">
              <thead>
                <tr>
                  {cleanup ? (
                    <th scope="col">
                      <input
                        type="checkbox"
                        aria-label="Clean up every film that can be cleaned"
                        checked={cleanable.length > 0 && cleanable.every((row) => picked.has(row.dir))}
                        disabled={!cleanable.length}
                        onChange={(event) =>
                          setPicked(event.target.checked ? new Set(cleanable.map((row) => row.dir)) : new Set())
                        }
                      />
                    </th>
                  ) : null}
                  <th scope="col">Film</th>
                  <th scope="col">Final</th>
                  <th scope="col">Video</th>
                  <th scope="col">Tests</th>
                  <th scope="col">Old</th>
                  <th scope="col">Other</th>
                  <th scope="col">Total</th>
                  {cleanup ? <th scope="col">Can go</th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <StorageFilmRow
                    key={row.dir}
                    row={row}
                    cleanup={cleanup}
                    checked={picked.has(row.dir)}
                    open={open.has(row.dir)}
                    onCheck={check}
                    onToggle={toggle}
                  />
                ))}
              </tbody>
            </table>
            {rows.length ? null : <p className="storagenote">There are no films in the work folder.</p>}
          </div>
          <div className="mfoot">
            <span className="note">
              {!cleanup
                ? null
                : planning
                  ? "Checking which films can be cleaned up…"
                  : !cleanable.length
                    ? "No film can be cleaned up. A film qualifies when its final is verified and up to date."
                    : !picked.size
                      ? "Tick the films, then what to delete."
                      : !chosen.length
                        ? "Tick what to delete."
                        : null}
            </span>
            <div className="spacer" />
            <Button variant="ghost" onClick={close}>
              Close
            </Button>
            {cleanup ? (
              <Button variant="danger" disabled={!chosen.length || planning} onClick={() => setConfirming(chosen)}>
                {chosen.length ? `Delete ${cleanupSummary(chosen)}…` : "Delete…"}
              </Button>
            ) : null}
          </div>
        </div>
      )}
    </Modal>
  );
}

function CleanupReport({ results }: { results: CleanupResult[] }) {
  const freed = results.reduce((sum, film) => sum + film.freed, 0);
  const kept = results.flatMap((film) =>
    film.results
      .filter((file) => file.status === "skipped" || file.status === "failed")
      .map((file) => ({ ...file, folder: film.folder })),
  );
  const recycled = results.some((film) => film.results.some((file) => file.status === "recycled"));
  return (
    <div className="storagereport" role="status">
      <b>{recycled ? `${formatBytes(freed)} moved to the Recycle Bin.` : `${formatBytes(freed)} freed.`}</b>
      {kept.length ? (
        <>
          {" "}
          {kept.length} file{kept.length === 1 ? " was" : "s were"} kept:
          <ul>
            {kept.map((file) => (
              <li key={`${file.folder}/${file.path}`}>
                {file.folder}, {file.path}: {file.reason}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
