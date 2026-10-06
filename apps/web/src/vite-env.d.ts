/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly NEXT_PUBLIC_API_URL?: string;
  readonly NEXT_PUBLIC_REALTIME_URL?: string;
  readonly NEXT_PUBLIC_MARKET_DATA_STALE_FOREX_MS?: string;
  readonly NEXT_PUBLIC_MARKET_DATA_STALE_METAL_MS?: string;
  readonly NEXT_PUBLIC_MARKET_DATA_STALE_INDEX_MS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
