import { cllOrigin, hdrSummary, isMeasured } from "../../lib/hdrInfo";
import type { VideoDraft } from "../../lib/videoForm";
import { Field } from "../Field";
import type { VideoCardProps } from "./types";

const CLL_MODE_HELP: Record<VideoDraft["cllMode"], string> = {
  full: "Reads the whole film once before the encode. It adds hours, and gives the real values.",
  source: "Uses the metadata of the source. No extra time, but the values may be too low.",
  off: "Writes the values above as they are.",
};

/** HDR10, HDR10+ and Dolby Vision: what the source has, what is kept, and the light levels. */
export function HdrCard({ film, draft, setDraft }: VideoCardProps) {
  const { source, output } = hdrSummary(film);
  const canBake = Boolean(film.isP7Fel) && film.codec === "x265";
  const saved = film.videoConfig;
  const typed = draft.maxCll.trim() !== (saved?.max_cll ?? "").trim();
  const measured = isMeasured(saved?.max_cll_from);
  return (
    <section className="card videocard">
      <h2>HDR</h2>
      <dl className="hdrfacts">
        <div>
          <dt>Source</dt>
          <dd>{source}</dd>
        </div>
        <div>
          <dt>Encode</dt>
          <dd>{output}</dd>
        </div>
      </dl>
      {canBake || draft.bake ? (
        <label className="check hdrbake">
          <input
            type="checkbox"
            checked={draft.bake}
            onChange={(event) => setDraft((current) => ({ ...current, bake: event.target.checked }))}
          />
          <span>
            <b>Bake the FEL layer into the picture</b>
            <small>
              {draft.bake
                ? "The enhancement layer is merged before encoding, so its grain and highlights are kept."
                : "Off: only the base layer is encoded and the enhancement layer is lost."}
            </small>
          </span>
        </label>
      ) : null}
      <div className="form videoform-tight">
        <Field label="Max CLL, FALL" htmlFor="video-max-cll" info="Brightest pixel and brightest frame average, in nits.">
          <input
            id="video-max-cll"
            className="inp"
            value={draft.maxCll}
            onChange={(event) => setDraft((current) => ({ ...current, maxCll: event.target.value }))}
            placeholder="for example 770,204"
            spellCheck={false}
          />
        </Field>
        <Field label="Before the encode" htmlFor="video-cll-mode">
          <select
            id="video-cll-mode"
            className="inp"
            value={draft.cllMode}
            onChange={(event) =>
              setDraft((current) => ({ ...current, cllMode: event.target.value as VideoDraft["cllMode"] }))
            }
          >
            <option value="full">Measure the film</option>
            <option value="source">Use source metadata</option>
            <option value="off">Do not measure</option>
          </select>
        </Field>
      </div>
      <div className="videonote">
        {typed ? "Typed by you." : cllOrigin(draft.maxCll, saved?.max_cll_from)}{" "}
        {draft.cllMode === "full" && measured && !typed
          ? "It is measured again only if the picture changes."
          : CLL_MODE_HELP[draft.cllMode]}
      </div>
    </section>
  );
}
