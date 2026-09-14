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
