import type { Film } from "../../data/types";
import { isBitrateFilm, parseRate } from "../../lib/batch";
import { cx } from "../../lib/cx";
import { formatDecimal, formatThousands } from "../../lib/film-mapping/format";

interface BatchPointsProps {
  film: Film;
  /** Value in the CRF field. */
  text: string;
  editable: boolean;
  onPick: (crf: string) => void;
}

/** The measured tests of one film. A click on a row puts its CRF in the field. */
export function BatchPoints({ film, text, editable, onPick }: BatchPointsProps) {
  const model = film.crfModel;
  if (!model) {
    return (
      <p className="batch-detail-empty">
        {isBitrateFilm(film)
          ? "Compact films are encoded at a fixed bitrate, so there is no CRF curve."
          : "No CRF tests yet. Queue tests to see the predicted bitrate and quality here."}
      </p>
    );
  }
  const current = parseRate(film, text);
  const recommended = model.recommended === null ? null : formatDecimal(model.recommended, 1);
  return (
    <div className="batch-points">
      <table aria-label={`Measured tests of ${film.title}`}>
        <thead>
          <tr>
            <th scope="col">CRF</th>
            <th scope="col">Sample kb/s</th>
            <th scope="col">QP B</th>
            <th scope="col">Ratio</th>
            <th scope="col">VMAF</th>
            <th scope="col">5% low</th>
          </tr>
        </thead>
        <tbody>
          {model.points.map((point) => {
            const crf = formatDecimal(point.crf);
            const isCurrent = current === point.crf;
            return (
              <tr
                key={crf}
                className={cx(editable && "is-pickable", isCurrent && "is-current")}
                onClick={editable ? () => onPick(crf) : undefined}
              >
                <td>
                  {editable ? (
                    <button type="button" aria-label={`Use CRF ${crf}`} aria-pressed={isCurrent}>
                      {crf}
                    </button>
                  ) : (
                    crf
                  )}
                </td>
                <td>{formatThousands(point.kbps)}</td>
                <td>{point.qpB.toFixed(2)}</td>
                <td>{(point.kbps / 1000 / point.qpB).toFixed(2)}</td>
                <td>{point.vmaf?.toFixed(2) ?? "—"}</td>
                <td>{point.low5?.toFixed(2) ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl className="batch-facts">
        {recommended ? (
          <div>
            <dt>Recommended by the tests</dt>
            <dd>
              {editable ? (
                <button type="button" className="batch-link" onClick={() => onPick(recommended)}>
                  Use CRF {recommended}
                </button>
              ) : (
                `CRF ${recommended}`
              )}
            </dd>
          </div>
        ) : null}
        {model.srcKbps ? (
          <div>
            <dt>Source video</dt>
            <dd>{formatThousands(model.srcKbps)} kb/s</dd>
          </div>
        ) : null}
        {model.averageSlope ? (
          <div>
            <dt>Accuracy</dt>
            <dd>One CRF measured. Test a second one for a better prediction.</dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}
