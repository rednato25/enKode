import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";
import type { SetupResult } from "../lib/setup";
import { SetupScreen } from "./SetupScreen";

interface NoFilmStateProps {
  loading: boolean;
  configured: boolean;
  /** The folder the setup offers; undefined when this build has no setup. */
  setupFolder: string | undefined;
  onSetupDone: (result: SetupResult) => void;
  error: string | null;
  createDisabled: boolean;
  createBlockedReason: string | undefined;
  onOpenSettings: () => void;
  onRetry: () => void;
  onNewFilm: () => void;
}

/** The main area while there is no film: loading, first setup, an error, or empty. */
export function NoFilmState({
  loading,
  configured,
  setupFolder,
  onSetupDone,
  error,
  createDisabled,
  createBlockedReason,
  onOpenSettings,
  onRetry,
  onNewFilm,
}: NoFilmStateProps) {
  const settingsButton = (
    <Button variant="primary" onClick={onOpenSettings}>
      Open Settings
    </Button>
  );
  if (loading) {
    return (
      <EmptyState
        icon="info"
        title="Loading films…"
        description="Reading film folders and film.py state."
      />
    );
  }
  if (!configured && setupFolder) {
    return <SetupScreen suggested={setupFolder} onDone={onSetupDone} onManual={onOpenSettings} />;
  }
  if (!configured) {
    return (
      <EmptyState
        icon="settings"
        title="Set up enKode"
        description="Choose the enKode tools folder, film.py engine, Python, and your workspace folder in Settings."
        action={settingsButton}
      />
    );
  }
  if (error) {
    return (
      <EmptyState
        icon="info"
        title="Could not read films"
        description={`${error} Check the paths in Settings and try again.`}
        action={
          <>
            {settingsButton}
            <Button onClick={onRetry}>Retry</Button>
          </>
        }
      />
    );
  }
  return (
    <EmptyState
      icon="film"
      title="No films found"
      description="Check the work folder in Settings."
      action={
        <Button
          variant="primary"
          disabled={createDisabled}
          title={createBlockedReason}
          onClick={onNewFilm}
        >
          Create film
        </Button>
      }
    />
  );
}
