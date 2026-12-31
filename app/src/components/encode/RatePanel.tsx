import type { ReactNode } from "react";
import type { Film } from "../../data/types";
import { isBitrateFilm, parseRate, predictRate, RATIO_HELP, recommendedCrf, savedRate } from "../../lib/batch";
import { crfStep, predictedRange, videoSizeMb } from "../../lib/crfModel";
import { estimateEncodeSeconds, formatEstimate } from "../../lib/encodeEstimate";
import { formatKbps, formatSize, formatThousands } from "../../lib/units";

interface RatePanelProps {
  film: Film;
  films: readonly Film[];
  /** The typed CRF or bitrate. */
  value: string;
  onChange: (value: string) => void;
  onSubmit?: () => void;
  disabled?: boolean;
  /** Buttons next to the field. */
  children?: ReactNode;
}

/** The CRF or bitrate to encode with, and what the film should come out as. Nothing starts from here. */
export function RatePanel({ film, films, value, onChange, onSubmit, disabled, children }: RatePanelProps) {
  const bitrate = isBitrateFilm(film);
  const typed = parseRate(film, value);
  const invalid = typed === null;
  const prediction = predictRate(film, value);
  const recommended = recommendedCrf(film);
  const model = film.crfModel;
  const range = model && typed !== null && !bitrate ? predictedRange(model, typed) : null;
  const seconds = estimateEncodeSeconds(film, films);
  const id = `rate-${film.id}`;

  const facts: { label: string; value: string; note?: string; title?: string }[] = [];
  if (prediction) {
    facts.push({
      label: "Bitrate",
      value: `~${formatKbps(prediction.kbps)}`,
      note: prediction.pctOfSource !== null ? `${Math.round(prediction.pctOfSource)}% of the source video` : undefined,
    });
    if (prediction.sizeMb !== null) facts.push({ label: "Video size", value: `~${formatSize(prediction.sizeMb)}` });
    if (prediction.ratio !== null) {
      facts.push({
        label: "Ratio",
        value: prediction.ratio.toFixed(2),
        title: RATIO_HELP,
      });
    }
    if (prediction.vmaf !== null) {
      facts.push({
        label: "VMAF",
        value: prediction.vmaf.toFixed(1),
        note: [prediction.low5 !== null && `worst 5%: ${prediction.low5.toFixed(1)}`, film.hasHdr && "rough for HDR"].filter(Boolean).join(", ") || undefined,
      });
    }
  }
  const more: string[] = [];
  if (prediction && model && typed !== null && !bitrate) {
    const step = crfStep(model, typed);
    const size = model.seconds ? `, ${formatSize(videoSizeMb(step, model.seconds))}` : "";
    more.push(`0.1 CRF is about ${formatKbps(step)}${size}.`);
  }
  if (seconds !== null) more.push(`The encode takes about ${formatEstimate(seconds)}, like finished films.`);
  const tested = model?.points.map((point) => point.crf) ?? [];
  const [lowest, highest] = [Math.min(...tested), Math.max(...tested)];
  const outside = !bitrate && tested.length > 1 && typed !== null && (typed < lowest - 0.5 || typed > highest + 0.5);

  return (
    <div className="ratepanel">
      <div className="ratepanel-choice">
        <label className="ratefield" htmlFor={id}>
          <span>{bitrate ? "Bitrate" : "CRF"}</span>
          <input
            id={id}
            value={value}
            inputMode={bitrate ? "numeric" : "decimal"}
            disabled={disabled}
            aria-invalid={invalid}
            aria-describedby={invalid ? `${id}-error` : undefined}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || invalid || !onSubmit) return;
              event.preventDefault();
              onSubmit();
            }}
            spellCheck={false}
            autoComplete="off"
          />
          {bitrate ? <small>kb/s</small> : null}
        </label>
        {recommended !== null && typed !== recommended ? (
          <button type="button" className="linkbutton" disabled={disabled} onClick={() => onChange(String(recommended))}>
            Starting point from the tests: {recommended}
          </button>
        ) : recommended !== null ? (
          <span className="note">
            {model?.limited ? "Starting point from the tests, under 75% of the source" : "Starting point from the tests"}
          </span>
        ) : null}
        <div className="spacer" />
        {children}
      </div>
      {invalid ? (
        <div className="form-error" id={`${id}-error`} role="alert">
          {bitrate ? "Enter kb/s between 100 and 100000." : "Enter one CRF between 0 and 51, for example 17.5."}
        </div>
      ) : facts.length ? (
        <dl className="ratefacts">
          {facts.map((fact) => (
            <div key={fact.label} title={fact.title}>
              <dt>{fact.label}</dt>
              <dd>{fact.value}</dd>
              {fact.note ? <dd className="ratefacts-note">{fact.note}</dd> : null}
            </div>
          ))}
        </dl>
      ) : null}
      {!invalid && more.length ? <div className="ratepanel-more">{more.join(" ")}</div> : null}
      {!invalid && !bitrate && !model ? (
        <div className="ratepanel-note">
          {film.hasTests
            ? "The tests have no results table yet, so the bitrate is unknown. Build it on the Tests tab."
            : `No tests yet, so the bitrate is unknown. CRF ${savedRate(film) || "—"} is only the starting value.`}
        </div>
      ) : outside ? (
        <div className="ratepanel-note is-warning" role="status">
          Outside the tested CRFs ({lowest} to {highest}): these numbers are a rough guess. Test CRF {typed} to know them.
        </div>
      ) : range ? (
        <div className="ratepanel-note">
          Your finished films came out between {formatThousands(range.low)} and {formatThousands(range.high)} kb/s from tests like
          these.
        </div>
      ) : model?.averageSlope && !bitrate ? (
        <div className="ratepanel-note">Only one CRF was measured, so other values are rough.</div>
      ) : null}
    </div>
  );
}
