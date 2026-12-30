import type { Film } from "../../data/types";
import { limitChoice } from "../../lib/limitChoice";
import { formatKbps, formatSize } from "../../lib/units";

interface LimitChoiceProps {
  film: Film;
  /** The CRF in the field below; null while it is not a number. */
  crf: number | null;
  disabled: boolean;
  onPick: (crf: number) => void;
}

/** Shown only when the 75% limit gives a film fewer bits than it needs. Picking a row fills the field; nothing is saved. */
export function LimitChoice({ film, crf, disabled, onPick }: LimitChoiceProps) {
  const choice = limitChoice(film);
  if (!choice) return null;
  return (
    <div className="limitchoice">
      <p>{choice.text}</p>
      <table aria-label="Two CRFs to choose from">
        <thead>
          <tr>
            <th scope="col">Choice</th>
            <th scope="col">Bitrate</th>
            <th scope="col">Video size</th>
            <th scope="col">Of source</th>
            <th scope="col">Ratio</th>
            <th scope="col">VMAF</th>
          </tr>
        </thead>
        <tbody>
          {choice.options.map(({ crf: value, label, recommended, prediction }) => (
            <tr key={label} className={crf === value ? "is-chosen" : undefined}>
              <th scope="row">
                <label>
                  <input
                    type="radio"
                    name={`limit-${film.id}`}
                    checked={crf === value}
                    disabled={disabled}
                    onChange={() => onPick(value)}
                  />
                  <span>
                    CRF {value}
                    <small>
                      {label}
                      {recommended ? ", recommended" : ""}
                    </small>
                  </span>
                </label>
              </th>
              <td>~{formatKbps(prediction.kbps)}</td>
              <td>{prediction.sizeMb === null ? "—" : `~${formatSize(prediction.sizeMb)}`}</td>
              <td>{prediction.pctOfSource === null ? "—" : `${Math.round(prediction.pctOfSource)}%`}</td>
              <td>{prediction.ratio.toFixed(2)}</td>
              <td title={prediction.vmaf === null ? "Known only between the measured CRFs. Test this CRF to see it." : undefined}>
                {prediction.vmaf === null ? "—" : prediction.vmaf.toFixed(1)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {choice.remux ? <p className="limitremux">{choice.remux}</p> : null}
    </div>
  );
}
