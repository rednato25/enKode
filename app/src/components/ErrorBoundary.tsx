import { Component, type ErrorInfo, type ReactNode } from "react";
import { errorText } from "../lib/errors";
import { Button } from "./Button";

interface ErrorBoundaryProps {
  /** What failed, as the user knows it: "This page", "This window". */
  what: string;
  /** A new value clears the error: another film, tab or dialog. */
  resetKey?: string;
  /** Closes what failed. Without it only "Try again" is offered. */
  onClose?: () => void;
  /** Over the page, for a dialog that failed. */
  floating?: boolean;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: unknown;
  failed: boolean;
}

/** One broken page or dialog must not take the rest of the window, or running jobs' controls, with it. */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null, failed: false };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { error, failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`${this.props.what} failed`, error, info.componentStack);
  }

  componentDidUpdate(previous: ErrorBoundaryProps) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.reset();
  }

  private reset = () => this.setState({ error: null, failed: false });

  render() {
    if (!this.state.failed) return this.props.children;
    const { what, onClose, floating } = this.props;
    return (
      <div className={`boundary${floating ? " floating" : ""}`} role="alert">
        <h2>{what} could not be shown</h2>
        <p>Running jobs are not affected. Your saved settings are safe.</p>
        <p className="boundary-detail">{errorText(this.state.error)}</p>
        <div className="boundary-actions">
          {onClose ? (
            <Button
              variant="primary"
              onClick={() => {
                onClose();
                this.reset();
              }}
            >
              Close
            </Button>
          ) : null}
          <Button onClick={this.reset}>Try again</Button>
        </div>
      </div>
    );
  }
}