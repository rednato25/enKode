import { cx } from "../lib/cx";
import type { StepState } from "../data/types";
import { Icon } from "./Icon";

interface StepItem {
  label: string;
  sub: string;
  state: StepState;
}

interface StepperProps {
  steps: StepItem[];
  ariaLabel?: string;
}

export function Stepper({ steps, ariaLabel = "Encode steps" }: StepperProps) {
  return (
    <div className="stepper" aria-label={ariaLabel}>
      {steps.map((step, index) => (
        <div
          key={step.label}
          className={cx(
            "step",
            step.state === "done" && "done",
            step.state === "active" && "active",
            step.state === "optional" && "optional",
          )}
          aria-current={step.state === "active" ? "step" : undefined}
        >
          <span className="sr-only">
            {step.state === "done"
              ? "Done"
              : step.state === "active"
                ? "Current step"
                : step.state === "optional"
                  ? "Optional"
                  : "Pending"}
            {": "}
          </span>
          <div className="orb">
            {step.state === "done" ? (
              <Icon name="check" size={12} strokeWidth={3} />
            ) : (
              index + 1
            )}
          </div>
          <div className="sl">{step.label}</div>
          <div className="ss">{step.sub}</div>
        </div>
      ))}
    </div>
  );
}
