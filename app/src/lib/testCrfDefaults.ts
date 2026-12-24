/**
 * The engine writes its automatic test list as "current CRF ± 1" (for example
 * 18.9,19.9,20.9). Show the integer band as the default instead of repeating
 * the odd starting value in the Tests field.
 */
export function normalizeTestCrfInput(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const items = trimmed.split(/[,\s]+/).filter(Boolean);
  const numbers = items.map(Number);
  const autoBand =
    items.length === 3 &&
    numbers.every(Number.isFinite) &&
    numbers.every((number) => !Number.isInteger(number)) &&
    Math.abs(numbers[1] - numbers[0] - 1) < 0.001 &&
    Math.abs(numbers[2] - numbers[1] - 1) < 0.001;
  return autoBand ? numbers.map((number) => String(Math.floor(number))).join(",") : trimmed;
}
