/**
 * D-53: the USDT quantity to send for a trader net. The net has 8 decimals; USDT on Tron and
 * Ethereum has 6, so the amount is rounded UP to the token's decimals (BEP20 has 18: unchanged).
 * The API enforces the same rule; this only prefills the form. Integer arithmetic on the scaled
 * value: no floating point ever touches a money amount.
 */
const NET_PATTERN = /^(0|[1-9][0-9]*)\.([0-9]{8})$/;
const SCALE = 8;

function tokenDecimals(network: string): number {
  return /bsc|bep20/i.test(network) ? 18 : 6;
}

/** The net rounded up to the token's decimals, written with 8 decimals; null when it is not a net. */
export function usdtQuantityForNet(net: string | null, network: string): string | null {
  const match = net === null ? null : NET_PATTERN.exec(net);
  if (match === null) return null;
  const decimals = tokenDecimals(network);
  const scaled = BigInt(`${match[1]}${match[2]}`);
  const step = decimals >= SCALE ? 1n : 10n ** BigInt(SCALE - decimals);
  const rounded = ((scaled + step - 1n) / step) * step;
  const digits = rounded.toString().padStart(SCALE + 1, "0");
  return `${digits.slice(0, -SCALE)}.${digits.slice(-SCALE)}`;
}
