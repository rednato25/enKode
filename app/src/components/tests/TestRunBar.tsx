import { useId, useState } from "react";
import type { Film } from "../../data/types";
import { isBitrateFilm, normalizeCrfList, savedRate } from "../../lib/batch";
import type { SampleRequest } from "../../lib/queue";
import { sampleOptions } from "../../lib/testSample";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { TestListField } from "../TestListField";

export type TestMode = "crf" | "bitrate";

interface TestRunBarProps {
  film: Film;
  /** The CRFs to test; the comparison of settings uses them too. */
  list: string;
  onList: (list: string) => void;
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
  /** There are results: these are more tests. */
  again?: boolean;
  onRun: (value: string, variants: string[], mode: TestMode, sample?: SampleRequest) => void;
  onQueue: (value: string, variants: string[], mode: TestMode, sample?: SampleRequest) => void;
}

/** Which tests to make. They only measure: the CRF stays the user's choice. */
export function TestRunBar({
  film,
  list,
  onList,
  autoSupported,
  sampleSupported,
  disabled,
  blockedReason,
  queueWorking,
  primary,
  again = false,
  onRun,
  onQueue,
}: TestRunBarProps) {
  const bitrate = isBitrateFilm(film);
  const [choosing, setChoosing] = useState(false);
  const [size, setSize] = useState("");
  const sampleId = useId();
  const sizes = sampleOptions(film);
  const sample = sampleSupported ? sizes.find((option) => option.value === size)?.request : undefined;

  const value = bitrate ? savedRate(film) : normalizeCrfList(list);
  const waits = Boolean(blockedReason);
  const ready = Boolean(value) && !queueWorking && (waits || !disabled);
  const start = () => {
    if (!value || !ready) return;
    (waits ? onQueue : onRun)(value, [], bitrate ? "bitrate" : "crf", sample);
    setSize("");
  };

  return (
    <>
      <div className="testbar">
        {again ? <h2 className="testbar-title">{bitrate ? "Test again" : "Test more CRFs"}</h2> : null}
        {bitrate ? (
          <span className="testbar-fixed">
            Tests at {value ? `${value} kb/s` : "no bitrate yet"}, two passes
          </span>
        ) : (
          <TestListField value={list} autoSupported={autoSupported} onChange={onList} onSubmit={start} />
        )}
        {sampleSupported && (choosing || sample) ? (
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
        {sampleSupported && !choosing && !sample ? (
          <Button variant="ghost" title="How many scenes the tests are measured on." onClick={() => setChoosing(true)}>
            Sample size
          </Button>
        ) : null}
      </div>
      {sample && film.tests ? (
        <p className="note">
          This cuts a new sample. The tests in the table were measured on other scenes: they stay visible, but no longer
          count for the recommendation.
        </p>
      ) : null}
    </>
  );
}
