import type { DatabaseClient } from "@propfirm/database";
import type { RedisClientType } from "redis";
import { describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { RealtimeTicketService } from "./realtime-ticket.service.js";

Object.assign(process.env, {
  APP_ENV: "test",
  NODE_ENV: "test",
  DATABASE_URL: "postgresql://test:test@127.0.0.1:5433/test",
  REDIS_URL: "redis://127.0.0.1:6380",
});

const PRINCIPAL = Object.freeze({
  subjectId: "20000000-0000-4000-8000-000000000001",
  sessionId: "20000000-0000-4000-8000-000000000002",
  tokenVersion: 3n,
  surface: "TRADER" as const,
  role: "TRADER" as const,
});

function harness(validSession = true) {
  const values = new Map<string, string>();
  const ttlByKey = new Map<string, number>();
  const redis = {
    isOpen: true,
    set(key: string, value: string, options: { EX: number; NX: boolean }) {
      if (values.has(key)) return Promise.resolve(null);
      values.set(key, value);
      ttlByKey.set(key, options.EX);
      return Promise.resolve("OK");
    },
    getDel(key: string) {
      const value = values.get(key) ?? null;
      values.delete(key);
      return Promise.resolve(value);
    },
  } as unknown as RedisClientType;
  const database = {
    query: () =>
      Promise.resolve({
        command: "SELECT",
        rowCount: validSession ? 1 : 0,
        oid: 0,
        fields: [],
        rows: validSession
          ? [{ user_id: PRINCIPAL.subjectId, expires_at: new Date("2099-01-01T00:00:00.000Z") }]
          : [],
      }),
  } as unknown as DatabaseClient;
  const clients = {
    redis,
    database,
    connect: () => Promise.resolve(),
  } as unknown as RuntimeClients;
  return { service: new RealtimeTicketService(clients), values, ttlByKey };
}

describe("RealtimeTicketService", () => {
  it("stores only a hashed-key, short-lived opaque Trader ticket", async () => {
    const test = harness();

    const issued = await test.service.issue(PRINCIPAL);

    expect(issued.ticket).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.expiresIn).toBe(30);
    expect([...test.values.keys()][0]).not.toContain(issued.ticket);
    expect([...test.ttlByKey.values()]).toEqual([30]);
    const stored = [...test.values.values()][0]!;
    expect(stored).toContain(PRINCIPAL.subjectId);
    expect(stored).not.toContain("pf_trader_access");
    expect(stored).not.toContain("pf_trader_refresh");
  });

  it("atomically consumes a valid ticket and rejects replay", async () => {
    const test = harness();
    const issued = await test.service.issue(PRINCIPAL);

    await expect(test.service.consume(issued.ticket)).resolves.toEqual({
      userId: PRINCIPAL.subjectId,
      sessionId: PRINCIPAL.sessionId,
      tokenVersion: "3",
      sessionExpiresAt: "2099-01-01T00:00:00.000Z",
    });
    await expect(test.service.consume(issued.ticket)).rejects.toMatchObject({
      code: "REALTIME_TICKET_INVALID",
    });
  });

  it("rejects malformed tickets and a revoked or invalid session", async () => {
    const malformed = harness();
    await expect(malformed.service.consume("not-a-ticket")).rejects.toMatchObject({
      code: "REALTIME_TICKET_INVALID",
    });

    const revoked = harness(false);
    const issued = await revoked.service.issue(PRINCIPAL);
    await expect(revoked.service.consume(issued.ticket)).rejects.toMatchObject({
      code: "REALTIME_TICKET_SESSION_INVALID",
    });
    await expect(revoked.service.consume(issued.ticket)).rejects.toMatchObject({
      code: "REALTIME_TICKET_INVALID",
    });
  });
  it("revalidates live durable session authority without issuing or consuming another ticket", async () => {
    const identity = {
      userId: PRINCIPAL.subjectId,
      sessionId: PRINCIPAL.sessionId,
      tokenVersion: "3",
    };
    await expect(harness().service.validate(identity)).resolves.toMatchObject(identity);
    await expect(harness(false).service.validate(identity)).rejects.toMatchObject({
      code: "REALTIME_TICKET_SESSION_INVALID",
    });
  });
});
