import { useState } from "react";
import type { Film } from "../../data/types";
import { MAX_QUICK_VARIANTS, quickVerdict, signed, usualVariants, type QuickRow } from "../../lib/quickCompare";
import { formatThousands } from "../../lib/film-mapping/format";
import { Button } from "../Button";
import { Icon } from "../Icon";
import { VariantEditor } from "./VariantEditor";

export interface QuickCompareActions {
  onRun: (variants: string[]) => void;
  onQueue: (variants: string[]) => void;
  onOpenVsView: () => void;
  onUse: (row: QuickRow) => Promise<boolean>;
  onMakeDefault: (row: QuickRow) => Promise<boolean>;
}

interface QuickComparePanelProps extends QuickCompareActions {
  film: Film;
  disabled: boolean;
  blockedReason?: string;
  queueWorking: boolean;
}

/** Other encoder settings at the same bitrate, on a minute of film. No CRF comes out of it. */
export function QuickComparePanel({
  film,
  disabled,
  blockedReason,
  queueWorking,
  onRun,
  onQueue,
  onOpenVsView,
  onUse,
  onMakeDefault,
}: QuickComparePanelProps) {
  const [variants, setVariants] = useState<string[]>([]);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const result = film.quickCompare;
  const waits = Boolean(blockedReason);
  const ready = variants.length > 0 && !queueWorking && (waits || !disabled);
  const add = (specs: readonly string[]) =>
    setVariants((current) => {
      const names = new Set(current.map((item) => item.split(":")[0]));
      return [...current, ...specs.filter((item) => !names.has(item.split(":")[0]))].slice(0, MAX_QUICK_VARIANTS);
    });
  const save = (work: Promise<boolean>) => {
    setSaving(true);
    void work.finally(() => setSaving(false));
  };
  const locked = disabled || saving;
  const codec = film.codec;

  return (
    <section className="quickcompare" aria-labelledby="quick-compare-title">
      <h3 id="quick-compare-title">Compare settings</h3>
      <p className="note">
        Settings side by side at the same bitrate, on about a minute of the hardest scenes. Choose them here first, then test the
        CRF above.
      </p>
      <div className="testbar">
        {variants.map((variant) => (
          <span className="variantchip" key={variant}>
            {variant.slice(variant.indexOf(":") + 1).replace(/;/g, ", ")}
            <button
              type="button"
              aria-label={`Remove ${variant.split(":")[0]}`}
              onClick={() => setVariants((current) => current.filter((item) => item !== variant))}
            >
              <Icon name="close" size={11} strokeWidth={2} />
            </button>
          </span>
        ))}
        <Button
          variant="ghost"
          disabled={variants.length >= MAX_QUICK_VARIANTS}
          title="Lower AQ, more psy, better B-frames: one change each."
          onClick={() => add(usualVariants(film))}
        >
          Add the usual three
        </Button>
        <Button variant="ghost" aria-expanded={editing} onClick={() => setEditing((current) => !current)}>
          Add your own
        </Button>
        <Button
          variant={ready ? "primary" : "default"}
          disabled={!ready}
          title={waits ? `${blockedReason} The comparison runs when the queue reaches it.` : undefined}
          onClick={() => {
            (waits ? onQueue : onRun)(variants);
            setVariants([]);
            setEditing(false);
          }}
        >
          {queueWorking ? "Adding…" : waits ? "Queue comparison" : "Compare"}
        </Button>
      </div>
      {editing ? (
        <VariantEditor
          film={film}
          variants={variants}
          max={MAX_QUICK_VARIANTS}
          onAdd={(spec) => add([spec])}
          onClose={() => setEditing(false)}
        />
      ) : null}

      {result?.rows.length ? (
        <>
          {result.current ? null : (
            <p className="note" role="status">
              The film has other settings now. This table is about the old ones; the next comparison starts over.
            </p>
          )}
          <div className="tablecard">
            <table className={`teststable quicktable${result.current ? "" : " stale"}`}>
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
                        <Button size="sm" disabled={locked || !result.current} onClick={() => save(onUse(row))}>
                          Use for this film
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
                          onClick={() => save(onMakeDefault(row))}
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
              <Button size="sm" icon={<Icon name="external" size={14} />} onClick={onOpenVsView}>
                Compare in VSView
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}
