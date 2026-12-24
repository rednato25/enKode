import type { BridgeSettings } from "../lib/settings";
import { BatchScreen, type BatchScreenProps } from "../screens/BatchScreen";
import { useBatchActions } from "./useBatchActions";

interface BatchPageProps extends Omit<BatchScreenProps, "actions"> {
  paths: BridgeSettings;
  /** Start the queue runner unless it is paused or running. */
  startQueue: () => void;
  refreshWorkspace: () => Promise<void>;
}

/** The Batch page with its commands. */
export function BatchPage({ paths, startQueue, refreshWorkspace, ...screen }: BatchPageProps) {
  const actions = useBatchActions({ paths, films: screen.films, startQueue, refreshWorkspace });
  return <BatchScreen {...screen} actions={actions} />;
}
