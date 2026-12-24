import { DITHERS, PRESETS } from "../../lib/videoForm";
import { Field } from "../Field";
import { Segmented } from "../Segmented";
import type { VideoCardProps } from "./types";

export function RateCard({ draft, setDraft }: VideoCardProps) {
  const set = (patch: Partial<typeof draft>) => setDraft((current) => ({ ...current, ...patch }));
  return (
    <section className="card videocard">
      <h2>Rate &amp; preset</h2>
      <div className="form videoform-tight">
        <Field label="Rate control">
          <Segmented
            options={["CRF", "2-pass"]}
            value={draft.rc === "crf" ? "CRF" : "2-pass"}
            onChange={(value) => set({ rc: value === "CRF" ? "crf" : "2pass" })}
            label="Rate control"
          />
        </Field>
        {draft.rc === "crf" ? (
          <Field label="CRF" htmlFor="video-crf">
            <input
              id="video-crf"
              className="inp"
              value={draft.crf}
              inputMode="decimal"
              onChange={(event) => set({ crf: event.target.value })}
              spellCheck={false}
            />
          </Field>
        ) : (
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
        <Field label="Preset" htmlFor="video-preset">
          <select
            id="video-preset"
            className="inp"
            value={draft.preset}
            onChange={(event) => set({ preset: event.target.value })}
          >
            {PRESETS.map((preset) => (
              <option key={preset}>{preset}</option>
            ))}
          </select>
        </Field>
        <Field label="Dither" htmlFor="video-dither">
          <select
            id="video-dither"
            className="inp"
            value={draft.dither}
            onChange={(event) => set({ dither: event.target.value })}
          >
            {DITHERS.map((dither) => (
              <option key={dither}>{dither}</option>
            ))}
          </select>
        </Field>
        <Field
          label="Extra flags"
          htmlFor="video-extra"
          className="span2"
          info="Added after the tune, so they win. Advanced settings has a full editor."
        >
          <input
            id="video-extra"
            className="inp"
            value={draft.x265Extra}
            onChange={(event) => set({ x265Extra: event.target.value })}
            placeholder="for example --deblock -2:-2"
            spellCheck={false}
          />
        </Field>
      </div>
    </section>
  );
}
