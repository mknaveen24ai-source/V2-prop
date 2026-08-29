# Isolated MetaTrader 5 on Linux via Wine Environment
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive
ENV WINEDEBUG=-all

RUN dpkg --add-architecture i386 && \
    apt-get update && \
    apt-get install -y --no-install-recommends \
        wine64 \
        wine32 \
        xvfb \
        ca-certificates \
        curl && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /opt/mt5

# Placeholders for MT5 terminal setup and DWX EA integration
CMD ["/bin/sh", "-c", "echo 'MT5 Wine Bridge Container Initialized' && sleep infinity"]
