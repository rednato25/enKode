import { useState } from "react";
import type { Film } from "../../data/types";
import { isBitrateFilm, normalizeCrfList, savedRate } from "../../lib/batch";
import { MAX_QUICK_VARIANTS, quickVerdict, signed, usualVariants, type QuickRow } from "../../lib/quickCompare";
import { formatThousands } from "../../lib/film-mapping/format";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { Segmented } from "../Segmented";
import { MAX_VARIANTS, VariantEditor } from "./VariantEditor";
import { keepTestDraft, testDraft } from "../../lib/testDrafts";
import type { TestMode } from "./TestRunBar";

export interface QuickCompareActions {
  onRun: (variants: string[]) => void;
  onQueue: (variants: string[]) => void;
  onOpenVsView: () => void;
  onUse: (row: QuickRow) => Promise<boolean>;
  onMakeDefault: (row: QuickRow) => Promise<boolean>;
}

interface OtherSettingsProps {
  film: Film;
  /** The comparison at the same bitrate; missing in older engines. */
  quick?: QuickCompareActions;
  /** The CRFs of the test bar, for the tests at every CRF. */
  crfList: string;
  disabled: boolean;
  blockedReason?: string;
  queueWorking: boolean;
  onRunTests: (value: string, variants: string[], mode: TestMode) => void;
  onQueueTests: (value: string, variants: string[], mode: TestMode) => void;
}

const HOW = {
  same: "On about a minute of the hardest scenes, at the bitrate of the film settings. This says which settings look better.",
  crf: "Next to the CRF tests, on the whole sample. This says what the settings cost at each CRF.",
};

/** The one place to try other encoder settings: at the same bitrate, or at every CRF of the tests. */
export function OtherSettings({
  film,
  quick,
  crfList,
  disabled,
  blockedReason,
  queueWorking,
  onRunTests,
  onQueueTests,
}: OtherSettingsProps) {
  const [variants, setList] = useState<string[]>(() => testDraft(film.id).variants ?? []);
  const setVariants = (next: string[]) => {
    keepTestDraft(film.id, { variants: next });
    setList(next);
  };
  const [how, setHow] = useState<keyof typeof HOW>(quick ? "same" : "crf");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const result = film.quickCompare;
  // Once there are tests, the CRF is what is chosen here; the line in the header is enough then.
  const [open, setOpen] = useState(Boolean(result?.current && result.rows.length && !film.hasTests && !film.crfModel));
  const bitrate = isBitrateFilm(film);
  const value = bitrate ? savedRate(film) : normalizeCrfList(crfList);
  const max = how === "same" ? MAX_QUICK_VARIANTS : MAX_VARIANTS;
  const waits = Boolean(blockedReason);
  const tooMany = variants.length > max;
  const ready = variants.length > 0 && !tooMany && !queueWorking && (waits || !disabled) && (how === "same" || Boolean(value));
  const add = (specs: readonly string[]) => {
    const names = new Set(variants.map((item) => item.split(":")[0]));
    setVariants([...variants, ...specs.filter((item) => !names.has(item.split(":")[0]))].slice(0, max));
  };
  const start = () => {
    if (how === "same") (waits ? quick?.onQueue : quick?.onRun)?.(variants);
    else if (value) (waits ? onQueueTests : onRunTests)(value, variants, bitrate ? "bitrate" : "crf");
    setVariants([]);
    setEditing(false);
  };
  const save = (work: Promise<boolean> | undefined) => {
    if (!work) return;
    setSaving(true);
    void work.finally(() => setSaving(false));
  };
  const locked = disabled || saving;
  const codec = film.codec;
  const best = result?.current ? result.rows.find((row) => quickVerdict(row.against).tone === "better") : undefined;

  return (
    <details className="card foldcard quickcompare" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <h2>Try other settings</h2>
        <span className="note">
          {best ? `${best.changes.join(", ")} looked better` : result?.current && result.rows.length ? `${result.rows.length} compared` : "AQ, psy, B-frames… before you choose the CRF"}
        </span>
      </summary>
      <div className="testbar">
        {variants.map((variant) => (
          <span className="variantchip" key={variant}>
            {variant.slice(variant.indexOf(":") + 1).replace(/;/g, ", ")}
            <button
              type="button"
              aria-label={`Remove ${variant.split(":")[0]}`}
              onClick={() => setVariants(variants.filter((item) => item !== variant))}
            >
              <Icon name="close" size={11} strokeWidth={2} />
            </button>
          </span>
        ))}
        <Button
          variant="ghost"
          disabled={variants.length >= max}
          title="Lower AQ, more psy, better B-frames: one change each."
          onClick={() => add(usualVariants(film))}
        >
          Add 3 common changes
        </Button>
        <Button variant="ghost" aria-expanded={editing} onClick={() => setEditing((current) => !current)}>
          Add your own
        </Button>
      </div>
      {editing ? (
        <VariantEditor film={film} variants={variants} max={max} onAdd={(spec) => add([spec])} onClose={() => setEditing(false)} />
      ) : null}
      <div className="testbar">
        {quick ? (
          <Segmented
            label="How to compare"
            options={[
              { value: "same", label: "At the same bitrate" },
              { value: "crf", label: bitrate ? "With the tests" : "With the CRF tests" },
            ]}
            value={how}
            onChange={setHow}
          />
        ) : null}
        <Button
          variant={ready ? "primary" : "default"}
          disabled={!ready}
          title={waits ? `${blockedReason} The comparison runs when the queue reaches it.` : undefined}
          onClick={start}
        >
          {queueWorking ? "Adding…" : waits ? "Queue comparison" : "Compare"}
        </Button>
      </div>
      <p className="note quickhow">{tooMany ? `At most ${max} settings for the tests at every CRF. Remove some.` : HOW[how]}</p>

      {result?.rows.length ? (
        <>
          {result.current ? null : (
            <p className="note" role="status">
              The film has other settings now. This table is about the old ones; the next comparison starts over.
            </p>
          )}
          <div className="tablecard">
            <table aria-label="Compared settings" className={`teststable quicktable${result.current ? "" : " stale"}`}>
              <thead>
                <tr>
                  <th scope="col">Settings</th>
                  <th scope="col">Result</th>
                  <th scope="col" title="Difference from the film settings at the same bitrate. Less than 0.1 is noise.">
                    VMAF
                  </th>
                  <th scope="col" title="Fine detail and grain that is left, in points of the source. Less than 0.3 is noise.">
                    Grain
                  </th>
                  <th scope="col" title="How much bigger or smaller the film gets at the same CRF.">
                    Bits at same CRF
                  </th>
                  <th scope="col" aria-label="Use" />
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Film settings</td>
                  <td className="dim">CRF {result.base.crf}, {formatThousands(result.base.kbps)} kb/s</td>
                  <td>{result.base.vmaf?.toFixed(2) ?? "–"}</td>
                  <td>{result.base.detail === null ? "–" : `${result.base.detail.toFixed(1)}%`}</td>
                  <td>–</td>
                  <td />
                </tr>
                {result.rows.map((row) => {
                  const verdict = quickVerdict(row.against);
                  const extra = row.changes.some((change) => change.startsWith("extra="));
                  return (
                    <tr key={row.name}>
                      <td>{row.changes.join(", ")}</td>
                      <td>
                        <span className={`quickverdict ${verdict.tone}`}>{verdict.text}</span>
                      </td>
                      <td>{signed(row.against.vmaf)}</td>
                      <td>{signed(row.against.detail)}</td>
                      <td>{signed(row.against.bits, 0)}%</td>
                      <td className="quickuse">
                        <Button
                          size="sm"
                          disabled={locked || !result.current}
                          title="Use these settings for this film"
                          aria-label={`Use ${row.changes.join(", ")} for this film`}
                          onClick={() => save(quick?.onUse(row))}
                        >
                          Use
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={saving || extra || film.tier === "compact"}
                          title={
                            extra
                              ? "Extra flags cannot be a default."
                              : film.tier === "compact"
                                ? "The defaults are for Transparent films."
                                : `New ${codec} films start with these settings.`
                          }
                          onClick={() => save(quick?.onMakeDefault(row))}
                        >
                          Make default
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="testsfoot">
            <p className="note">Measured on {result.seconds} s of film. The numbers point at a difference; your eyes decide.</p>
            {result.vsview ? (
              <Button size="sm" icon={<Icon name="external" size={14} />} onClick={quick?.onOpenVsView}>
                Compare in VSView
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </details>
  );
}
