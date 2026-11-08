/**
 * Display-only formatting of exact decimal strings. No JavaScript number arithmetic is used on
 * money, rates or versions: values are only split, padded and trimmed as text.
 */

/** "1234.50000000" -> "$1,234.50"; extra fractional digits are kept only when non-zero. */
export function formatUsd(value: string): string {
  const negative = value.startsWith("-");
  const [whole = "0", fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const trimmed = fraction.replace(/0+$/, "").padEnd(2, "0");
  return `${negative ? "-" : ""}$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${trimmed}`;
}

/** "5.00000000" -> "5%"; "12.50000000" -> "12.5%". */
export function formatPercent(value: string): string {
  const [whole = "0", fraction = ""] = value.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return `${whole}${trimmed === "" ? "" : `.${trimmed}`}%`;
}

/** "10000.00000000" or "10000" -> "$10,000". */
export function formatSize(value: string): string {
  const [whole = "0", fraction = ""] = value.split(".");
  const trimmed = fraction.replace(/0+$/, "");
  return `$${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${trimmed === "" ? "" : `.${trimmed}`}`;
}

export function formatInstant(value: string | null): string {
  if (value === null) return "Not set";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d+Z$/, " UTC");
}

/** Text compare of two non-negative decimal strings against 0..100 (no float parsing). */
export function isRatePercentText(value: string): boolean {
  return /^(?:100(?:\.0{1,8})?|(?:\d|[1-9]\d)(?:\.\d{1,8})?)$/.test(value.trim());
}

/** Exact 8 dp compare of non-negative decimal strings; -1, 0 or 1. */
export function compareDecimalText(a: string, b: string): number {
  const split = (v: string): [string, string] => {
    const [whole = "0", fraction = ""] = v.split(".");
    return [whole.replace(/^0+(?=\d)/, ""), fraction.padEnd(8, "0")];
  };
  const [aw, af] = split(a);
  const [bw, bf] = split(b);
  if (aw.length !== bw.length) return aw.length < bw.length ? -1 : 1;
  if (aw !== bw) return aw < bw ? -1 : 1;
  if (af !== bf) return af < bf ? -1 : 1;
  return 0;
}
