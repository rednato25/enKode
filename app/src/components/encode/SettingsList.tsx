import type { Film } from "../../data/types";
import { filmSettings } from "../../lib/filmSettings";

/** film.json as it is now; the planned value only where it differs. */
export function SettingsList({ film }: { film: Film }) {
  return (
    <dl className="settingslist">
      {filmSettings(film).map(({ label, value, planned }) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            {value}
            {planned ? <span className="settingplanned">planned {planned}</span> : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
