import { useState, type ReactNode } from "react";
import type { Film } from "../../data/types";
import { finalChecks, type CheckLine } from "../../lib/finalChecks";
import type { FinalActionKey, FinalRunOptions } from "../../screens/FinalScreen";
import { Button } from "../Button";
import { ConfirmDialog } from "../ConfirmDialog";
import { Pill } from "../Pill";

interface ChecksSectionProps {
  film: Film;
  busy: boolean;
  blockedReason?: string;
  onRun: (action: FinalActionKey, options?: FinalRunOptions) => void;
}

function Row({ name, line, action }: { name: string; line: CheckLine; action?: ReactNode }) {
  return (
    <div className="checkrow">
      <b>{name}</b>
      <Pill tone={line.tone}>{line.label}</Pill>
      <span>{line.note}</span>
      {action}
    </div>
  );
}

/** Is the final current, does it pass, how good is it. */
export function ChecksSection({ film, busy, blockedReason, onRun }: ChecksSectionProps) {
  const [confirmVmaf, setConfirmVmaf] = useState(false);
  const { freshness, verify, vmaf } = finalChecks(film);
  const reason = !film.hasFinal ? "Available once the final MKV exists." : busy ? "Wait for this film's running job to finish." : blockedReason;
  return (
    <>
      <div className="checkrows">
        <Row name="Settings" line={freshness} />
        <Row
          name="Verify"
          line={verify}
          action={
            <Button size="sm" disabled={Boolean(reason)} title={reason ?? "film verify"} onClick={() => onRun("verify")}>
              Verify final
            </Button>
          }
        />
        <Row
          name="VMAF"
          line={vmaf}
          action={
            <>
              {film.finalVmaf && !film.finalFreshness?.vmaf_stale ? (
                <Button size="sm" variant="ghost" disabled={Boolean(reason)} title={reason ?? "Source and final at the twelve weakest places, in VSView."} onClick={() => onRun("worst")}>
                  Open the weakest places
                </Button>
              ) : null}
              <Button size="sm" variant="ghost" disabled={Boolean(reason)} title={reason ?? "film vmaf"} onClick={() => setConfirmVmaf(true)}>
                Measure VMAF
              </Button>
            </>
          }
        />
      </div>
      {film.finalVerify?.output ? (
        <details className="checkoutput">
          <summary>Verify output</summary>
          <pre>{film.finalVerify.output}</pre>
        </details>
      ) : null}
      {confirmVmaf ? (
        <ConfirmDialog
          title="Measure VMAF of the whole film?"
          description="It compares every frame with the source and keeps the processor busy for a long time. The release does not need it."
          confirmLabel="Measure VMAF"
          onConfirm={() => {
            setConfirmVmaf(false);
            onRun("vmaf");
          }}
          onClose={() => setConfirmVmaf(false)}
        />
      ) : null}
    </>
  );
}
