import { PRESETS } from "../lib/videoForm";

const USUAL = ["slow", "slower", "veryslow"];

/** The presets a transparent encode uses first; the others are for quick trials. */
export function PresetSelect({ id, value, onChange }: { id: string; value: string; onChange: (preset: string) => void }) {
  return (
    <select id={id} className="inp" value={value} onChange={(event) => onChange(event.target.value)}>
      <optgroup label="Usual">
        {USUAL.map((preset) => (
          <option key={preset}>{preset}</option>
        ))}
      </optgroup>
      <optgroup label="Others">
        {PRESETS.filter((preset) => !USUAL.includes(preset)).map((preset) => (
          <option key={preset}>{preset}</option>
        ))}
      </optgroup>
    </select>
  );
}
