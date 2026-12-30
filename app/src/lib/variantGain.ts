/** A variant against the film's own settings at the bitrate the variant used, so that extra bits do not look like quality. */
export interface VariantGain {
  /** VMAF of the variant minus VMAF of the film settings at the same bitrate. */
  vmaf: number;
  /** Bits the variant needs for the same VMAF, in percent: -5 = 5% fewer than the film settings. */
  bits: number;
  verdict: "better" | "equal" | "worse";
}

interface MeasuredTest {
  kbps: number;
  vmaf: number;
}

/** Below this the difference is within what the interpolation and two decimals of VMAF can tell. */
export const EQUAL_BITS = 3;
/** How far outside the measured bitrates the line of the film settings is still used. */
const REACH = 1.2;

/**
 * VMAF is close to linear in log(bitrate) between two tests. null when the film settings were not measured at two
 * bitrates, or not near the bitrate of the variant.
 */
export function variantGain(variant: MeasuredTest, base: MeasuredTest[]): VariantGain | null {
  const usable = ({ kbps, vmaf }: MeasuredTest) => Number.isFinite(kbps) && kbps > 0 && Number.isFinite(vmaf);
  if (!usable(variant)) return null;
  const points = base
    .filter(usable)
    .sort((a, b) => a.kbps - b.kbps)
    // a CRF and a 2-pass test at almost the same bitrate give no usable slope
    .filter((point, index, all) => index === 0 || point.kbps > all[index - 1].kbps * 1.01);
  if (points.length < 2) return null;
  if (variant.kbps < points[0].kbps / REACH || variant.kbps > points[points.length - 1].kbps * REACH) return null;
  const above = points.findIndex((point) => point.kbps >= variant.kbps);
  const high = above < 0 ? points.length - 1 : Math.max(1, above);
  const [a, b] = [points[high - 1], points[high]];
  const slope = (b.vmaf - a.vmaf) / Math.log(b.kbps / a.kbps);
  if (!(slope > 0)) return null;
  const vmaf = variant.vmaf - (a.vmaf + slope * Math.log(variant.kbps / a.kbps));
  const bits = (Math.exp(-vmaf / slope) - 1) * 100;
  return { vmaf, bits, verdict: Math.abs(bits) < EQUAL_BITS ? "equal" : bits < 0 ? "better" : "worse" };
}

export function variantGainText(gain: VariantGain): string {
  if (gain.verdict === "equal") return "same as the film settings at this bitrate";
  return `${Math.round(Math.abs(gain.bits))}% ${gain.bits < 0 ? "fewer" : "more"} bits than the film settings for the same VMAF`;
}

export function variantGainTitle(gain: VariantGain): string {
  const sign = gain.vmaf < 0 ? "−" : "+";
  return (
    `${sign}${Math.abs(gain.vmaf).toFixed(2)} VMAF against the film settings at the same bitrate, estimated from their tests. ` +
    "VMAF says little about grain: compare the two in VSView."
  );
}
