import { Button } from "../components/Button";
import { EmptyState } from "../components/EmptyState";

interface NoFilmStateProps {
  loading: boolean;
  configured: boolean;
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
