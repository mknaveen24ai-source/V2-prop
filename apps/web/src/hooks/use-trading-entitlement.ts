import { useEffect, useState } from "react";
import { tradingEntitlement, type TradingEntitlement } from "../lib/billing-api";
export function useTradingEntitlement(accountId: string | null, symbol: string | null) {
  const [clockVersion, setClockVersion] = useState(0);
  const [snapshot, setSnapshot] = useState<{
    accountId: string;
    symbol: string;
    data: TradingEntitlement;
  } | null>(null);
  useEffect(() => {
    if (!accountId || !symbol) return;
    const c = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      try {
        const data = await tradingEntitlement(accountId!, symbol!, c.signal);
        if (c.signal.aborted) return;
        setSnapshot({ accountId: accountId!, symbol: symbol!, data });
        timer = setTimeout(
          () => {
            setClockVersion((v) => v + 1);
            void load();
          },
          Date.parse(data.validUntil) > Date.now()
            ? Math.min(5000, Date.parse(data.validUntil) - Date.now())
            : 5000,
        );
      } catch {
        if (!c.signal.aborted) {
          setSnapshot(null);
          timer = setTimeout(() => void load(), 5000);
        }
      }
    }
    void load();
    return () => {
      c.abort();
      clearTimeout(timer);
    };
  }, [accountId, symbol]);
  void clockVersion;
  return snapshot?.accountId === accountId &&
    snapshot.symbol === symbol &&
    Date.now() < Date.parse(snapshot.data.validUntil)
    ? snapshot.data
    : null;
}
