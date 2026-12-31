import type { Film } from "../../data/types";
import { filmSettings } from "../../lib/filmSettings";

/** film.json as it is now; the planned value only where it differs. */
export function SettingsList({ film }: { film: Film }) {
  return (
    <dl className="settingslist">
      {filmSettings(film).map(({ label, value, planned, why }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {value}
            {why ? <span className="settingwhy">{why}</span> : null}
            {planned ? <span className="settingplanned">planned {planned}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
