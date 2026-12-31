import { Field } from "../Field";
import { PresetSelect } from "../PresetSelect";
import type { VideoCardProps } from "./types";

/** The preset, and the bitrate of a 2-pass film. The CRF is chosen where its result is shown: Tests, Encode and Batch. */
export function RateCard({ draft, setDraft }: VideoCardProps) {
  const set = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  const crf = draft.rc === "crf";
  return (
    <section className="card videocard">
      <h2>Rate &amp; preset</h2>
      <div className="form videoform-tight">
        {crf ? null : (
          <Field label="Bitrate (kb/s)" htmlFor="video-bitrate">
            <input
              id="video-bitrate"
              className="inp"
              value={draft.bitrate}
              inputMode="numeric"
              onChange={(event) => set({ bitrate: event.target.value })}
              spellCheck={false}
            />
          </Field>
        )}
        <Field label="Preset" htmlFor="video-preset" className={crf ? "span2" : undefined}>
          <PresetSelect id="video-preset" value={draft.preset} onChange={(preset) => set({ preset })} />
        </Field>
      </div>
      <p className="cropnote">{crf ? `CRF ${draft.crf || "not set"}. It is chosen on Tests, next to what it gives.` : "2-pass always gives this bitrate."}</p>
      <button type="button" className="linkbutton" onClick={() => set({ rc: crf ? "2pass" : "crf" })}>
        {crf ? "Use a fixed bitrate (2-pass) instead of a CRF" : "Use a CRF instead of a fixed bitrate"}
      </button>
    </section>
  );
}
