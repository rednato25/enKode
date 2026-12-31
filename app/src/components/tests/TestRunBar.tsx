import { useId, useState } from "react";
import type { Film } from "../../data/types";
import { isBitrateFilm, normalizeCrfList, savedRate } from "../../lib/batch";
import type { SampleRequest } from "../../lib/queue";
import { sampleOptions } from "../../lib/testSample";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { TestListField } from "../TestListField";
import { MAX_VARIANTS, VariantEditor } from "./VariantEditor";

export type TestMode = "crf" | "bitrate";

interface TestRunBarProps {
  film: Film;
  /** The engine can pick the CRFs itself (film test auto). */
  autoSupported: boolean;
  /** The engine can cut samples of other sizes. */
  sampleSupported: boolean;
  /** The engine is missing, or this film is being written. */
  disabled: boolean;
  /** Why tests cannot run now; they are queued then. */
  blockedReason?: string;
  queueWorking: boolean;
  primary: boolean;
  onRun: (value: string, variants: string[], mode: TestMode, sample?: SampleRequest) => void;
  onQueue: (value: string, variants: string[], mode: TestMode, sample?: SampleRequest) => void;
}

/** Which tests to make. They only measure: the CRF stays the user's choice. */
export function TestRunBar({
  film,
  autoSupported,
  sampleSupported,
  disabled,
  blockedReason,
  queueWorking,
  primary,
  onRun,
  onQueue,
}: TestRunBarProps) {
  const bitrate = isBitrateFilm(film);
  const [list, setList] = useState(() => (film.tests?.crfInput ?? film.testCrfInput ?? "").replace(/,\s*/g, ", "));
  const [variants, setVariants] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [size, setSize] = useState("");
  const sampleId = useId();
  const sizes = sampleOptions(film);
  const sample = sampleSupported ? sizes.find((option) => option.value === size)?.request : undefined;

  const value = bitrate ? savedRate(film) : normalizeCrfList(list);
  const waits = Boolean(blockedReason);
  const ready = Boolean(value) && !queueWorking && (waits || !disabled);
  const start = () => {
    if (!value || !ready) return;
    (waits ? onQueue : onRun)(value, variants, bitrate ? "bitrate" : "crf", sample);
    setSize("");
  };

  return (
    <>
      <div className="testbar">
        {bitrate ? (
          <span className="testbar-fixed">
            Tests at {value ? `${value} kb/s` : "no bitrate yet"}, two passes
          </span>
        ) : (
          <TestListField value={list} autoSupported={autoSupported} onChange={setList} onSubmit={start} />
        )}
        {sampleSupported && (editing || sample) ? (
          <label className="testsample" htmlFor={sampleId}>
            <span>Sample</span>
            <select
              id={sampleId}
              className="inp"
              value={sample ? size : ""}
              title="More scenes predict the whole film better and take longer."
              onChange={(event) => setSize(event.target.value)}
            >
              {sizes.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Button
          variant={primary ? "primary" : "default"}
          icon={waits ? undefined : <Icon name="play" size={14} />}
          disabled={!ready}
          title={waits ? `${blockedReason} The tests run when the queue reaches them.` : undefined}
          onClick={start}
        >
          {queueWorking ? "Adding…" : waits ? "Queue tests" : "Run tests"}
        </Button>
        <Button variant="ghost" aria-expanded={editing} onClick={() => setEditing((current) => !current)}>
          {sampleSupported ? "Variants and sample" : "Add variant"}
        </Button>
        {variants.map((variant) => (
          <span className="variantchip" key={variant}>
            {variant}
            <button
              type="button"
              aria-label={`Remove variant ${variant}`}
              onClick={() => setVariants((current) => current.filter((item) => item !== variant))}
            >
              <Icon name="close" size={11} strokeWidth={2} />
            </button>
          </span>
        ))}
        {variants.length >= MAX_VARIANTS ? <span className="note">At most {MAX_VARIANTS} variants per run.</span> : null}
      </div>
      {sample && film.tests ? (
        <p className="note">
          This cuts a new sample. The tests in the table were measured on other scenes: they stay visible, but no longer
          count for the recommendation.
        </p>
      ) : null}
      {editing ? (
        <VariantEditor
          film={film}
          variants={variants}
          onAdd={(spec) => setVariants((current) => [...current, spec])}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </>
  );
}
