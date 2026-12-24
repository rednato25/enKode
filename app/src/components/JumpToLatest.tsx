import type { FollowTail } from "../lib/useFollowTail";
import { Icon } from "./Icon";

/** Shown over a log while the reader is above its end. Its parent needs the class "followbox". */
export function JumpToLatest({ tail }: { tail: FollowTail }) {
  if (tail.following) return null;
  return (
    <button type="button" className="jumplatest" onClick={tail.jumpToLatest}>
      <Icon name="arrowDown" size={12} />
      Jump to latest
    </button>
  );
}
