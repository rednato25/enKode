import type { Film } from "../../data/types";
import type { VideoCheck, VideoDraft } from "../../lib/videoForm";

export interface VideoCardProps {
  film: Film;
  draft: VideoDraft;
  setDraft: (update: (current: VideoDraft) => VideoDraft) => void;
}

export interface CheckedVideoCardProps extends VideoCardProps {
  check: VideoCheck;
  /** Why an engine action cannot start now. */
  blockedReason?: string;
  /** Why VSView cannot be opened now. A job of another film does not matter. */
  previewReason?: string;
}
