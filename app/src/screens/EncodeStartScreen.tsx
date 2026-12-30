import { useState } from "react";
import type { Film } from "../data/types";
import { Button } from "../components/Button";
import { EncodeActions, type EncodeQueueState } from "../components/encode/EncodeActions";
import { RatePanel } from "../components/encode/RatePanel";
import { SettingsList } from "../components/encode/SettingsList";
import { isBitrateFilm, parseRate, rateDoubt, savedRate } from "../lib/batch";
import { afterEncodeText } from "../lib/filmSettings";
import { cllWillBeMeasured, hdrSummary } from "../lib/hdrInfo";
import { useRebasedDraft } from "../lib/rebaseDraft";

interface EncodeStartScreenProps {
  film: Film;
  films: readonly Film[];
  busy: boolean;
  blockedReason?: string;
  reencode?: boolean;
  /** The engine records when the CRF was chosen. */
  rateKnown: boolean;
  queue: EncodeQueueState;
  /** Typed before this page was left for another tab. */
  draft?: { rate?: string; noMux?: boolean };
  onDraft?: (patch: { rate?: string; noMux?: boolean }) => void;
  onStart: (options: { crf: string | null; noMux: boolean }) => void;
  onQueue: (options: { crf: string | null }) => void;
  onOpenQueue: () => void;
  onOpenTests: () => void;
  onOpenVideo: () => void;
  onBack?: () => void;
}

export function EncodeStartScreen({
  film,
  films,
  busy,
  blockedReason,
  reencode = false,
  rateKnown,
  queue,
  draft,
  onDraft,
  onStart,
  onQueue,
  onOpenQueue,
  onOpenTests,
  onOpenVideo,
  onBack,
}: EncodeStartScreenProps) {
  const bitrate = isBitrateFilm(film);
  // Follows film.json (tests, Batch) until the user types.
  const { draft: rate, setDraft } = useRebasedDraft(savedRate(film), draft?.rate);
  const setRate = (next: string) => {
    setDraft(next);
    onDraft?.({ rate: next });
  };
  const [noMux, setNoMux] = useState(draft?.noMux ?? false);

  const typed = parseRate(film, rate);
  const { problems } = hdrSummary(film);
  const disabled = busy || typed === null || problems.length > 0;
  const crf = bitrate || typed === null ? null : String(typed);
  const doubt = rateKnown && !bitrate && film.crfModel && rate === savedRate(film) ? rateDoubt(film) : null;
  const waits = Boolean(blockedReason) || queue.running;

  return (
    <div className="encodebody">
      {problems.map((problem) => (
        <div className="video-error" key={problem} role="alert">
          {problem}
        </div>
      ))}
      <section className="card encodestart">
        <div className="encodestart-head">
          <h2>{reencode ? "Encode again" : "Encode"}</h2>
          {onBack ? (
            <Button size="sm" variant="ghost" onClick={onBack}>
              Back to the finished encode
            </Button>
          ) : null}
        </div>
        <RatePanel film={film} films={films} value={rate} onChange={setRate} disabled={busy || bitrate || Boolean(queue.position)}>
          <EncodeActions
            queue={queue}
            blockedReason={blockedReason}
            disabled={disabled}
            onStart={() => onStart({ crf, noMux })}
            onQueue={() => onQueue({ crf })}
            onOpenQueue={onOpenQueue}
          />
        </RatePanel>
        {doubt ? (
          <div className="ratepanel-note">
            This CRF was not chosen after the last tests.{" "}
            <button type="button" className="linkbutton" onClick={onOpenTests}>
              Open Tests
            </button>
          </div>
        ) : null}
        {reencode && waits ? (
          <div className="ratepanel-note">
            The queue keeps the finished video when CRF and settings are still the same. To encode it again anyway, start it when
            nothing else runs.
          </div>
        ) : null}
        {bitrate ? (
          <div className="ratepanel-note">
            Two passes. To change the bitrate,{" "}
            <button type="button" className="linkbutton" onClick={onOpenVideo}>
              open Video
            </button>
            .
          </div>
        ) : null}
      </section>

      <div className="encodestart-grid">
        <section className="card">
          <h2>Settings</h2>
          <SettingsList film={film} />
        </section>
        <section className="card">
          <h2>What happens</h2>
          <ol className="encodeplan">
            {film.videoConfig?.bake ? <li>Split the Dolby Vision layers and bake the FEL layer.</li> : null}
            {cllWillBeMeasured(film) ? <li>Measure the light levels. This reads the whole film once.</li> : null}
            <li>Encode the video.</li>
            {noMux && !waits ? (
              <li>Stop. Audio and mux stay for you to run.</li>
            ) : (
              <li>Convert audio, mux and check the final: {afterEncodeText(film)}.</li>
            )}
          </ol>
          {waits || queue.position ? null : (
            <label className="check">
              <input type="checkbox" checked={!noMux} onChange={(event) => {
                  setNoMux(!event.target.checked);
                  onDraft?.({ noMux: !event.target.checked });
                }} />
              Continue with audio and mux
            </label>
          )}
          {film.hasFinal ? (
            <div className="ratepanel-note">
              The current final MKV {waits ? "moves to an old_ folder" : "is replaced after the new one is written"}.
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
