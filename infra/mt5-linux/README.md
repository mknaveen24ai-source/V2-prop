# MT5 Linux / Wine Bridge Isolation

This infrastructure directory contains the containerization scripts and documentation for running MetaTrader 5 on Linux using Wine with the DWX Connect Expert Advisor (EA).

## Architectural Isolation Rule

- **Strict Isolation**: MT5 / Wine operates in its own isolated container or dedicated VM instance.
- **Interface Bridge**: Communicates strictly with `apps/engine` via ZeroMQ / TCP / WebSocket through the `MarketDataProvider` abstraction interface.
- **Provider Swap**: The trading engine does not hard-code MT5 dependencies, allowing seamless replacement with FIX API or institutional market data providers.
