import type { AudioDefaultsForm } from "../../lib/audioDefaults";
import { ENGINE_LEGACY_WARNING } from "../../lib/engine";
import { Field } from "../Field";
import { Segmented, type SegmentedOption } from "../Segmented";

interface AudioDefaultsTabProps {
  /** null while it is read, or when it cannot be. */
  form: AudioDefaultsForm | null;
  engineReady: boolean;
  loading: boolean;
  error: string | null;
  path: string | null;
  disabled: boolean;
  onChange: (key: keyof AudioDefaultsForm, value: string) => void;
}

const FLAC: SegmentedOption = { value: "flac", label: "FLAC", title: "FLAC 16-bit" };
const DEE: SegmentedOption = { value: "dee", label: "DEE", title: "DD+ at the bitrate below" };
const COPY: SegmentedOption = { value: "copy", label: "Copy", title: "Keep the source track" };

const CONVERSIONS: { key: "mainStereo" | "mainSurround" | "objectAudio"; label: string; options: SegmentedOption[] }[] = [
  { key: "mainStereo", label: "1.0 and 2.0", options: [FLAC, DEE, COPY] },
  { key: "mainSurround", label: "3.0 to 7.1", options: [DEE, FLAC, COPY] },
  {
    key: "objectAudio",
    label: "Atmos and DTS:X",
    options: [
      { value: "atmos", label: "Atmos", title: "Keep the objects as DD+ Atmos. Only when the channels use DEE." },
      { value: "standard", label: "Standard", title: "Plain DD+ without objects" },
    ],
  },
];

const RATES: { label: string; compact: keyof AudioDefaultsForm; transparent: keyof AudioDefaultsForm }[] = [
  { label: "7.1 and Atmos", compact: "compact71", transparent: "transparent71" },
  { label: "3.0 to 6.1", compact: "compactSurround", transparent: "transparentSurround" },
  { label: "1.0 and 2.0", compact: "compactStereo", transparent: "transparentStereo" },
];

export function AudioDefaultsTab({
  form,
  engineReady,
  loading,
  error,
  path,
  disabled,
  onChange,
}: AudioDefaultsTabProps) {
  if (!engineReady) return <div className="engine-warning">{ENGINE_LEGACY_WARNING}</div>;
  if (!form) {
    return loading ? (
      <div className="note">Reading the audio defaults…</div>
    ) : (
      <div className="engine-warning" role="alert">
        {error ?? "The audio defaults are not available."}
      </div>
    );
  }
  const rate = (key: keyof AudioDefaultsForm, label: string, max = 1536) => (
    <input
      id={`audio-default-${key}`}
      className="inp audio-default-input"
      type="number"
      min={32}
      max={max}
      value={form[key]}
      disabled={disabled}
      aria-label={label}
      onChange={(event) => onChange(key, event.target.value)}
    />
  );
  return (
    <div className="audio-defaults">
      {error ? (
        <div className="engine-warning" role="alert">
          {error}
        </div>
      ) : null}
      <div className="settings-help">For new films. Films you already created keep their audio plan.</div>
      <div className="audio-default-conversions">
        {CONVERSIONS.map(({ key, label, options }) => (
          <div className="audio-default-conversion" key={key}>
            <span className="audio-default-conversion-label">{label}</span>
            <Segmented label={`Convert ${label}`} value={form[key]} onChange={(value) => onChange(key, value)} options={options} />
          </div>
        ))}
      </div>
      <table className="audio-defaults-table">
        <thead>
          <tr>
            <th scope="col">DD+ bitrate, kb/s</th>
            <th scope="col">Compact</th>
            <th scope="col">Transparent</th>
          </tr>
        </thead>
        <tbody>
          {RATES.map(({ label, compact, transparent }) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              <td>{rate(compact, `Compact ${label}`)}</td>
              <td>{rate(transparent, `Transparent ${label}`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label="Stereo commentary, AAC kb/s" htmlFor="audio-default-commentaryAac" className="audio-default-commentary">
        {rate("commentaryAac", "Stereo commentary AAC", 512)}
      </Field>
      <div className="note">
        Fixed by the rules of PTP, BLU and LST: lossy audio and lossy commentary are copied, DD+ 3.0 has 320 kb/s and 4.0 has 448,
        6.1 becomes 5.1, a lossless mono commentary DD+ 192 and an isolated score DD+ 256.
      </div>
      {path ? (
        <div className="note">
          Saved in <code>{path}</code>
        </div>
      ) : null}
    </div>
  );
}
