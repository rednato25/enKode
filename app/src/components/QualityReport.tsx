import type { Film } from "../data/types";
import { finalQualityReport } from "../lib/finalQuality";
import { BFRAMES_TITLE } from "../lib/film-mapping/progress";
import { formatKbps, formatSize } from "../lib/units";

/** Actual x264 results next to the calibrated test prediction, with the final VMAF when it was measured. */
export function QualityReport({ film }: { film: Film }) {
  const report = finalQualityReport(film);
  if (!report) return null;
  const sourceKbps = film.crfModel?.srcKbps ?? film.tests?.bitrate?.sourceKbps ?? null;
  const sourcePercent = sourceKbps ? Math.round((report.actualKbps / sourceKbps) * 100) : null;
  const hasPrediction =
    report.predictedKbps !== null ||
    report.predictedSizeMb !== null ||
    report.predictedQpB !== null ||
    report.predictedRatio !== null;
  const rows: { label: string; actual: string; predicted: string }[] = [
    {
      label: "Bitrate",
      actual: formatKbps(report.actualKbps) + (sourcePercent !== null ? `, ${sourcePercent}% of the source video` : ""),
      predicted: report.predictedKbps !== null ? `~${formatKbps(report.predictedKbps)}` : "—",
    },
    {
      label: "Video size",
      actual: report.actualSizeMb !== null ? formatSize(report.actualSizeMb) : "—",
      predicted: report.predictedSizeMb !== null ? `~${formatSize(report.predictedSizeMb)}` : "—",
    },
    {
      label: "QP of B-frames",
      actual: report.actualQpB !== null ? report.actualQpB.toFixed(2) : "—",
      predicted: report.predictedQpB !== null ? `~${report.predictedQpB.toFixed(1)}` : "—",
    },
    {
      label: "Ratio",
      actual: report.actualRatio !== null ? report.actualRatio.toFixed(2) : "—",
      predicted: report.predictedRatio !== null ? `~${report.predictedRatio.toFixed(2)}` : "—",
    },
  ];
  const ratioTone =
    report.actualRatio === null ? "" : report.actualRatio < 0.9 ? " is-bad" : report.actualRatio > 1.1 ? " is-plenty" : " is-ok";
  const histogram = report.bframes?.buckets ?? [];
  const maxBucket = Math.max(...histogram, 1);
  return (
    <div className="qualityreport">
      <table className="resulttable" aria-label="Final quality report">
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Value</span>
            </th>
            <th scope="col">Encode</th>
            {hasPrediction ? <th scope="col">Tests predicted</th> : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className={row.label === "Ratio" ? ratioTone.trim() : undefined}>
              <th scope="row">{row.label}</th>
              <td>{row.actual}</td>
              {hasPrediction ? <td>{row.predicted}</td> : null}
            </tr>
          ))}
        </tbody>
      </table>

      {report.kbpsDiffPct !== null && Math.abs(report.kbpsDiffPct) >= 1 ? (
        <div className="ratepanel-note">
          The bitrate came out {Math.abs(report.kbpsDiffPct).toFixed(0)}% {report.kbpsDiffPct > 0 ? "higher" : "lower"} than the tests said.
          {report.qpDiff !== null ? ` B-frame QP is ${report.qpDiff >= 0 ? "+" : ""}${report.qpDiff.toFixed(2)} against the prediction.` : ""}
        </div>
      ) : null}
      {report.crf === null && report.targetBitrate !== null ? (
        <div className="ratepanel-note">2-pass target: {formatKbps(report.targetBitrate)}. Tests only predict CRF encodes.</div>
      ) : null}
      {report.crf !== null && !hasPrediction ? (
        <div className="ratepanel-note">No calibrated test prediction is available for this CRF. Compare with the table on Tests.</div>
      ) : null}

      {report.warnings.map((warning) => (
        <div key={warning.text} className={`quality-warning is-${warning.tone}`} role={warning.tone === "bad" ? "alert" : "status"}>
          {warning.text}
        </div>
      ))}

      {report.bframes ? (
        <div className="quality-bframes">
          <div className="quality-subhead">B-frames histogram</div>
          <div
            className="quality-bars"
            role="img"
            aria-label={`B-frames histogram, limit ${report.bframes.limit}, last bucket ${report.bframes.hit.toFixed(1)}%`}
          >
            {histogram.map((value, index) => (
              <span
                key={index}
                className={`quality-bar${index === report.bframes!.limit ? " is-limit" : ""}${index === report.bframes!.limit && value > 5 ? " is-hot" : ""}`}
                style={{ height: `${Math.max(3, (100 * value) / maxBucket)}%` }}
                title={`${index} consecutive B-frame${index === 1 ? "" : "s"}: ${value.toFixed(1)}%`}
              />
            ))}
          </div>
          <div className="quality-bframes-line" title={BFRAMES_TITLE}>
            <span>
              Cap {report.bframes.limit}: <b>{report.bframes.hit.toFixed(1)}%</b> reached the limit
              {report.bframes.hit > 5 ? " (target up to 5%)." : " — within the 5% target."}
            </span>
            {report.bframesAdvice ? <b className="is-hot">{report.bframesAdvice}</b> : null}
          </div>
        </div>
      ) : null}

      <div className="quality-vmaf">
        <b>Final VMAF</b>
        {report.vmaf ? (
          <>
            <span>
              Mean <b>{report.vmaf.mean.toFixed(2)}</b>, 5% low <b>{report.vmaf.p5.toFixed(2)}</b>, minimum{" "}
              <b>{report.vmaf.min.toFixed(2)}</b>.
            </span>
            {report.vmafStale ? <span className="quality-stale">Measured on an older final; measure it again for the current one.</span> : null}
          </>
        ) : (
          <span className="note">Not measured. Use Measure VMAF under Quality checks; the full film takes a long time.</span>
        )}
      </div>
    </div>
  );
}
