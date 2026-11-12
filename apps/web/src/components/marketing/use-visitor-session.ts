import { useEffect, useState } from "react";
import { getCurrentTrader } from "../../lib/trader-api";

/**
 * Whether the visitor already holds a trader session. The API is the only source of truth
 * (httpOnly cookies), so the landing asks `/api/v1/me` once. Any failure, including 401 and
 * network errors, means "not signed in"; the public flow (register) is always the safe default.
 */
export function useVisitorSession(): boolean {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let active = true;
    void getCurrentTrader()
      .then(() => {
        if (active) setSignedIn(true);
      })
      .catch(() => {
        if (active) setSignedIn(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return signedIn;
}
