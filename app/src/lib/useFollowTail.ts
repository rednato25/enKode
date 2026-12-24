import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

const AT_BOTTOM_PX = 24;

export interface FollowTail {
  /** False once the user scrolled up to read. */
  following: boolean;
  onScroll: () => void;
  jumpToLatest: () => void;
}

/** Keep a growing log at its end, but only while the reader is there. */
export function useFollowTail(ref: RefObject<HTMLElement | null>, content: unknown): FollowTail {
  const [following, setFollowing] = useState(true);
  const follow = useRef(true);

  const onScroll = useCallback(() => {
    const element = ref.current;
    if (!element) return;
    follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < AT_BOTTOM_PX;
    setFollowing(follow.current);
  }, [ref]);

  const jumpToLatest = useCallback(() => {
    const element = ref.current;
    follow.current = true;
    setFollowing(true);
    if (element) element.scrollTop = element.scrollHeight;
  }, [ref]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (element && follow.current) element.scrollTop = element.scrollHeight;
  }, [content, ref]);

  // A box that gets lower would leave the end below its edge.
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);

  return { following, onScroll, jumpToLatest };
}
