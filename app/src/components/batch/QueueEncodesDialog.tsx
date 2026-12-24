import { useEffect, useRef, useState } from "react";
import type { BatchErrors, FilmCheckResult, RateEntry } from "../../app/useBatchActions";
import type { Film } from "../../data/types";
import { isBitrateFilm, parseRate, predictRate, rateDoubt } from "../../lib/batch";
import { cx } from "../../lib/cx";
import { estimateEncodeSeconds, formatEstimate } from "../../lib/encodeEstimate";
import { errorText } from "../../lib/errors";
import { formatDecimal, formatThousands } from "../../lib/film-mapping/format";
import { filmLabel } from "../../lib/series";
import { Button } from "../Button";
import { BatchDialog } from "./BatchDialog";

/** One film of the preflight. */
export interface EncodeCandidate extends RateEntry {
  /** The value was typed or filled on the Batch page and is not saved yet. */
  typed: boolean;
}

interface QueueEncodesDialogProps {
  candidates: EncodeCandidate[];
  /** All films, for the time estimate. */
  films: Film[];
  /** Selected films that cannot be queued, already explained. */
  leftOut: string[];
  queuePaused: boolean;
  onCheck: (film: Film) => Promise<FilmCheckResult>;
  onQueue: (entries: RateEntry[]) => Promise<BatchErrors>;
  onClose: () => void;
  onDone: (message: string) => void;
}

const CHECKS_AT_ONCE = 3;
const MB_PER_GB = 1024;

/** `film check` for every film, a few at a time. */
function useFilmChecks(films: Film[], onCheck: QueueEncodesDialogProps["onCheck"]) {
  const [checks, setChecks] = useState<Record<string, FilmCheckResult>>({});
  const input = useRef({ films, onCheck });
  useEffect(() => {
    let closed = false;
    const waiting = [...input.current.films];
    const worker = async () => {
      for (let film = waiting.shift(); film && !closed; film = waiting.shift()) {
        const { id } = film;
        const result = await input.current
          .onCheck(film)
          .catch((caught: unknown) => ({ errors: [errorText(caught)], warnings: [], diskFree: null }));
        if (!closed) setChecks((current) => ({ ...current, [id]: result }));
      }
    };
    for (let index = 0; index < CHECKS_AT_ONCE; index += 1) void worker();
    return () => {
      closed = true;
    };
  }, []);
  return checks;
}

function rateLabel({ film, text }: RateEntry): string {
  const value = parseRate(film, text);
  if (value === null) return "—";
  return isBitrateFilm(film) ? `${formatThousands(value)} kb/s` : `CRF ${formatDecimal(value)}`;
}

const sum = (values: (number | null)[]) => values.reduce<number>((total, value) => total + (value ?? 0), 0);

/**
 * The only way from Batch to an encode: the films, their CRFs and problems, and
 * one confirmation that saves the CRFs and queues in the order shown.
 */
export function QueueEncodesDialog({
  candidates,
  films,
  leftOut,
  queuePaused,
  onCheck,
  onQueue,
  onClose,
  onDone,
}: QueueEncodesDialogProps) {
  // Fixed while the dialog is open: a refresh must not change what is confirmed.
  const [entries] = useState(candidates);
  const [notes] = useState(leftOut);
  const [choice, setChoice] = useState<Record<string, boolean>>({});
  const [working, setWorking] = useState(false);
  const [failures, setFailures] = useState<BatchErrors>(new Map());
  const [queued, setQueued] = useState<ReadonlySet<string>>(new Set());
  const checks = useFilmChecks(entries.map((entry) => entry.film), onCheck);

  const rows = entries.map((entry) => {
    const { film, text, typed } = entry;
    const check = checks[film.id];
    const doubt = typed ? null : rateDoubt(film);
    const valid = parseRate(film, text) !== null;
    const blocked = !valid || Boolean(check?.errors.length) || queued.has(film.id);
    return {
      entry,
      check,
      doubt,
      valid,
      blocked,
      checked: !blocked && (choice[film.id] ?? doubt === null),
      sizeMb: predictRate(film, text)?.sizeMb ?? null,
      seconds: estimateEncodeSeconds(film, films),
    };
  });
  // Said once when it is true of every film.
  const shared = rows.length > 1
    ? (rows[0].check?.warnings ?? []).filter((text) => rows.every((row) => row.check?.warnings.includes(text)))
    : [];
  const chosen = rows.filter((row) => row.checked);
  const checking = chosen.some((row) => !row.check);
  const totalSeconds = sum(chosen.map((row) => row.seconds));
  const sizeKnown = chosen.every((row) => row.sizeMb !== null);
  const timeKnown = chosen.every((row) => row.seconds !== null);
  const diskFree = Object.values(checks).find((check) => check.diskFree !== null)?.diskFree ?? null;

  const submit = async () => {
    if (working || !chosen.length) return;
    setWorking(true);
    const picked = chosen.map((row) => row.entry);
    let errors: BatchErrors;
    try {
      errors = await onQueue(picked);
    } catch (caught) {
      errors = new Map(picked.map((entry) => [entry.film.id, errorText(caught)]));
    }
    if (!errors.size) {
      const count = `${picked.length} ${picked.length === 1 ? "encode" : "encodes"} queued.`;
      onDone(queuePaused ? `${count} The queue is paused: resume it to start.` : count);
      return;
    }
    const done = picked.map((entry) => entry.film.id).filter((id) => !errors.has(id));
    setQueued((current) => new Set([...current, ...done]));
    setFailures(errors);
    setWorking(false);
  };

  const confirmLabel = working
    ? "Queueing…"
    : checking
      ? "Checking films…"
      : `Save CRFs and queue ${chosen.length} ${chosen.length === 1 ? "encode" : "encodes"}`;

  return (
    <BatchDialog
      title="Queue encodes"
      hint="Each one runs encode, audio and mux."
      className="batch-modal"
      onClose={onClose}
      footer={
        <>
          <div className="preflight-total" role="status">
            {chosen.length ? (
              <>
                <b>
                  {sizeKnown ? "" : "Over "}
                  {formatDecimal(sum(chosen.map((row) => row.sizeMb)) / MB_PER_GB, 1)} GB
                </b>{" "}
                of video,{" "}
                <b>{totalSeconds ? `${timeKnown ? "about" : "over"} ${formatEstimate(totalSeconds)}` : "time unknown"}</b>
                {diskFree === null ? "" : `. ${Math.round(diskFree / 1024 ** 3)} GB free on the disk`}
              </>
            ) : (
              "Check the films to queue."
            )}
          </div>
          <Button variant="ghost" onClick={onClose}>
            {queued.size ? "Close" : "Cancel"}
          </Button>
          <Button variant="primary" disabled={!chosen.length || checking || working} onClick={() => void submit()}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div
        className="preflight-list"
        role="group"
        aria-label="Films to encode, in queue order"
        tabIndex={-1}
        data-autofocus
      >
        {rows.map(({ entry, check, doubt, valid, blocked, checked, sizeMb, seconds }, index) => {
          const { film } = entry;
          const failure = failures.get(film.id);
          return (
            <label key={film.id} className={cx("preflight-film", !checked && "is-off")}>
              <input
                type="checkbox"
                checked={checked}
                disabled={blocked || working}
                onChange={(event) => setChoice((current) => ({ ...current, [film.id]: event.target.checked }))}
              />
              <span className="preflight-index">{index + 1}</span>
              <span className="preflight-name">
                <b>{filmLabel(film)}</b>
                {queued.has(film.id) ? <span data-tone="ok">Queued</span> : null}
                {failure ? <span data-tone="bad">Not queued: {failure}</span> : null}
                {valid ? null : (
                  <span data-tone="bad">Enter a valid {isBitrateFilm(film) ? "bitrate" : "CRF"} first.</span>
                )}
                {valid && doubt ? (
                  <span data-tone="warn">
                    {doubt}. Check the box to use {rateLabel(entry)}.
                  </span>
                ) : null}
                {check?.errors.map((error) => (
                  <span key={error} data-tone="bad">
                    {error}
                  </span>
                ))}
                {check?.warnings.filter((warning) => !shared.includes(warning)).map((warning) => (
                  <span key={warning}>{warning}</span>
                ))}
                {check ? null : <span>Checking…</span>}
              </span>
              <span className="preflight-rate">{rateLabel(entry)}</span>
              <span className="preflight-size">{sizeMb ? `${formatDecimal(sizeMb / MB_PER_GB, 1)} GB` : "—"}</span>
              <span className="preflight-time">{seconds ? formatEstimate(seconds) : "—"}</span>
            </label>
          );
        })}
      </div>
      {entries.length ? null : <p className="note">None of the selected films can be queued.</p>}
      {shared.map((warning) => (
        <p key={warning} className="note">
          All films: {warning}
        </p>
      ))}
      {notes.map((note) => (
        <p key={note} className="note">
          {note}
        </p>
      ))}
    </BatchDialog>
  );
}
