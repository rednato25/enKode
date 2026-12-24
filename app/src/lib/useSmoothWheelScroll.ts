import { useEffect } from "react";

/**
 * Gives the Tests page a short eased wheel scroll instead of a one-frame jump.
 * Keyboard, PageUp/PageDown, the thin scrollbar, and programmatic scrolling keep
 * their native behaviour. Only when the pointer is over the Tests scroll area.
 */
export function useSmoothWheelScroll(active = true): void {
  useEffect(() => {
    if (!active) return;
    const scroller = document.querySelector<HTMLElement>(
      '.film-screen[data-screen="tests"] .screen-scroll, .film-screen[data-screen="mux"] .screen-scroll',
    );
    if (!scroller) return;

    let target = scroller.scrollTop;
    let frame = 0;
    let lastApplied = target;

    const maxScroll = () => Math.max(0, scroller.scrollHeight - scroller.clientHeight);

    const tick = () => {
      const current = scroller.scrollTop;
      const difference = target - current;
      // Windows WebView rounds scrollTop to whole pixels. Stop directly on the
      // target once we're within a pixel so the easing cannot stall at 51/53.
      if (Math.abs(difference) <= 1) {
        lastApplied = target;
        scroller.scrollTop = target;
        frame = 0;
        return;
      }
      const next = current + difference * 0.3;
      lastApplied = next;
      scroller.scrollTop = next;
      frame = window.requestAnimationFrame(tick);
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaY === 0) return;
      const limit = maxScroll();
      if (limit <= 0) return;
      event.preventDefault();
      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 18
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? scroller.clientHeight * 0.85
            : 1;
      target = Math.max(0, Math.min(limit, target + event.deltaY * unit * 0.72));
      if (!frame) frame = window.requestAnimationFrame(tick);
    };

    const onScroll = () => {
      // A scrollbar drag or keyboard jump is external when it differs from the
      // position we wrote in the animation frame: stop easing and follow it.
      if (frame && Math.abs(scroller.scrollTop - lastApplied) > 2) {
        window.cancelAnimationFrame(frame);
        frame = 0;
      }
      if (!frame) target = scroller.scrollTop;
    };

    scroller.addEventListener("wheel", onWheel, { passive: false });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      scroller.removeEventListener("wheel", onWheel);
      scroller.removeEventListener("scroll", onScroll);
    };
  }, [active]);
}
