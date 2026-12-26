import type { Film } from "../data/types";

const TITLE =
  "From x264.log: the last value of consecutive B-frames is the share of runs that reached the B-frames limit. Up to 5% is the target.";

/** Suggests raising B-frames after an x264 encode whose last bucket is over 5%; it never changes the setting. */
export function BframesHint({ film, className = "tune-hint" }: { film: Film; className?: string }) {
  if (!film.bframesHint) return null;
  return (
    <div className={className} title={TITLE}>
      {film.bframesHint}
    </div>
  );
}
