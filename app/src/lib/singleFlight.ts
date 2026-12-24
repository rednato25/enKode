/**
 * Run an async job so that calls never overlap. A call that arrives while the
 * job runs gets one more run after it, shared by every such call: the caller
 * then knows the result is newer than its request.
 */
export function singleFlight(job: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let trailing: Promise<void> | null = null;

  const start = (): Promise<void> => {
    running = job().finally(() => {
      running = null;
    });
    return running;
  };

  return () => {
    if (!running) return start();
    trailing ??= running
      .catch(() => {})
      .then(() => {
        trailing = null;
        return start();
      });
    return trailing;
  };
}

/** Wait before retry number `attempt` (from 1): 2 s, 4 s, 8 s, … at most a minute. */
export function retryDelay(attempt: number): number {
  return Math.min(60_000, 2000 * 2 ** Math.max(0, Math.min(attempt, 10) - 1));
}
