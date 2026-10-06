const DECIMAL_STRING_PATTERN = /^([+-]?)(\d+)(\.\d+)?$/;

export function groupDecimalString(value: string): string {
  const match = DECIMAL_STRING_PATTERN.exec(value);
  if (match === null) return value;

  const sign = match[1] ?? "";
  const integer = match[2] ?? "";
  const fraction = match[3] ?? "";
  const groupedInteger = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

  return `${sign}${groupedInteger}${fraction}`;
}

export function formatCurrencyDecimal(value: string, currency: string): string {
  return `${currency} ${groupDecimalString(value)}`;
}

export function formatCurrencyForDisplay(value: string, currency: string): string {
  return `${currency} ${formatDecimalForDisplay(value)}`;
}

export function formatDecimalForDisplay(value: string, minimumFractionDigits = 2): string {
  const match = DECIMAL_STRING_PATTERN.exec(value);
  if (match === null) return value;

  const sign = match[1] ?? "";
  const integer = match[2] ?? "";
  const rawFraction = (match[3] ?? "").slice(1);
  let fraction = rawFraction;

  while (fraction.length > minimumFractionDigits && fraction.endsWith("0")) {
    fraction = fraction.slice(0, -1);
  }

  fraction = fraction.padEnd(minimumFractionDigits, "0");
  const groupedInteger = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

  return fraction.length === 0
    ? `${sign}${groupedInteger}`
    : `${sign}${groupedInteger}.${fraction}`;
}

export function formatPercentDecimal(value: string): string {
  return `${formatDecimalForDisplay(value, 0)}%`;
}

/** Exact display-only subtotal for catalog prices; checkout remains authoritative. */
export function sumDecimalLineItems(
  items: readonly Readonly<{ amount: string; quantity: number }>[],
): string {
  const parts = items.map(({ amount, quantity }) => {
    const match = /^(0|[1-9]\d*)(?:\.(\d+))?$/.exec(amount);
    if (match === null || !Number.isSafeInteger(quantity) || quantity < 0) {
      throw new TypeError("Line items require a nonnegative decimal amount and whole quantity.");
    }
    return { integer: match[1]!, fraction: match[2] ?? "", quantity };
  });
  const scale = Math.max(2, ...parts.map((part) => part.fraction.length));
  const multiplier = 10n ** BigInt(scale);
  const units = parts.reduce(
    (sum, part) =>
      sum +
      (BigInt(part.integer) * multiplier + BigInt(part.fraction.padEnd(scale, "0"))) *
        BigInt(part.quantity),
    0n,
  );
  return `${units / multiplier}.${(units % multiplier).toString().padStart(scale, "0")}`;
}

/** Exact fixed-digit, display-only rounding (half away from zero) using decimal strings. */
export function formatPriceForDisplay(value: string, digits: number): string {
  const match = DECIMAL_STRING_PATTERN.exec(value);
  if (match === null || !Number.isInteger(digits) || digits < 0 || digits > 8) return value;
  const sign = match[1] ?? "";
  const integer = match[2] ?? "";
  const fraction = (match[3] ?? "").slice(1);
  const retained = fraction.slice(0, digits).padEnd(digits, "0");
  let units = BigInt(`${integer}${retained}`);
  if ((fraction[digits] ?? "0") >= "5") units += 1n;
  const padded = units.toString().padStart(digits + 1, "0");
  const rounded = digits === 0 ? padded : `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
  return groupDecimalString(`${sign}${rounded}`);
}

/** Volume steps are independent of price ticks; retain nonzero fractional places. */
export function formatVolumeForDisplay(value: string): string {
  return formatDecimalForDisplay(value, 2);
}
