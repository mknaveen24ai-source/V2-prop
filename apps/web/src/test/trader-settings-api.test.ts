import { describe, expect, it, vi } from "vitest";
import type { ApiClient } from "../lib/api-client";
import {
  createTraderTicket,
  getTraderProfile,
  getTraderSecurityOverview,
  getTraderTicket,
  listTraderSessions,
  listTraderTickets,
  logoutAllTraderSessions,
  reopenTraderTicket,
  replyToTraderTicket,
  revokeTraderSession,
  updateTraderProfile,
} from "../lib/trader-settings-api";
import {
  profile,
  securityOverview,
  sessions,
  ticket,
  ticketDetail,
  TICKET_ID,
} from "./day42-test-fixtures";

function clientReturning(data: unknown): ApiClient {
  return { request: vi.fn().mockResolvedValue({ data }) };
}

describe("trader profile and security API boundaries", () => {
  it("uses the exact profile and security routes", async () => {
    const profileClient = clientReturning(profile);
    const updateClient = clientReturning(profile);
    const securityClient = clientReturning(securityOverview);

    await getTraderProfile(profileClient);
    await updateTraderProfile({ firstName: "Avery" }, updateClient);
    await getTraderSecurityOverview(securityClient);

    expect(profileClient.request).toHaveBeenCalledWith("/api/v1/me/profile");
    expect(updateClient.request).toHaveBeenCalledWith("/api/v1/me/profile", {
      method: "PATCH",
      json: { firstName: "Avery" },
    });
    expect(securityClient.request).toHaveBeenCalledWith("/api/v1/me/security");
  });

  it("maps only backend-provided session metadata without deriving a browser", async () => {
    const client = clientReturning(sessions);

    const result = await listTraderSessions(client);
    const first = result[0];
    expect(first).toBeDefined();
    if (first === undefined) throw new Error("Expected a session result");

    expect(client.request).toHaveBeenCalledWith("/api/v1/auth/sessions");
    expect(first).toEqual({
      id: sessions[0].id,
      deviceId: "desk-primary",
      userAgent: "Browser metadata supplied by API",
      createdIp: "203.0.113.10",
      lastIp: "203.0.113.11",
      createdAt: sessions[0].created_at,
      lastActiveAt: sessions[0].last_active_at,
      expiresAt: sessions[0].expires_at,
      revokedAt: null,
    });
    expect(first).not.toHaveProperty("browser");
    expect(first).not.toHaveProperty("current");
  });

  it("requires positive backend confirmation for revoke and logout-all", async () => {
    const revokeClient = clientReturning({ revoked: false });
    const logoutClient = clientReturning({ loggedOut: false });

    await expect(revokeTraderSession(sessions[0].id, revokeClient)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
    await expect(logoutAllTraderSessions(logoutClient)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("uses only the exact backend-confirmed session mutation paths", async () => {
    const revokeClient = clientReturning({ revoked: true });
    const logoutClient = clientReturning({ loggedOut: true });

    await revokeTraderSession(sessions[0].id, revokeClient);
    await logoutAllTraderSessions(logoutClient);

    expect(revokeClient.request).toHaveBeenCalledWith(`/api/v1/auth/sessions/${sessions[0].id}`, {
      method: "DELETE",
    });
    expect(logoutClient.request).toHaveBeenCalledWith("/api/v1/auth/logout-all", {
      method: "POST",
    });
  });
});
describe("trader support API boundaries", () => {
  it("uses exact trader-safe list, detail, create, reply, and reopen requests", async () => {
    const listClient = clientReturning([ticket]);
    const detailClient = clientReturning(ticketDetail);
    const createClient = clientReturning(ticket);
    const replyClient = clientReturning(ticketDetail.messages[0]);
    const reopenClient = clientReturning(ticket);

    await listTraderTickets(listClient);
    await getTraderTicket(TICKET_ID, detailClient);
    await createTraderTicket(
      {
        category: "PAYMENT",
        subject: "Payment review question",
        description: "Please explain the review state.",
      },
      "create-key",
      createClient,
    );
    await replyToTraderTicket(TICKET_ID, "More context", "reply-key", replyClient);
    await reopenTraderTicket(TICKET_ID, "More help needed", reopenClient);

    expect(listClient.request).toHaveBeenCalledWith("/api/v1/support/tickets?limit=50");
    expect(detailClient.request).toHaveBeenCalledWith(`/api/v1/support/tickets/${TICKET_ID}`);
    expect(createClient.request).toHaveBeenCalledWith("/api/v1/support/tickets", {
      method: "POST",
      headers: { "idempotency-key": "create-key" },
      json: {
        category: "PAYMENT",
        subject: "Payment review question",
        description: "Please explain the review state.",
      },
    });
    expect(replyClient.request).toHaveBeenCalledWith(
      `/api/v1/support/tickets/${TICKET_ID}/messages`,
      {
        method: "POST",
        headers: { "idempotency-key": "reply-key" },
        json: { message: "More context" },
      },
    );
    expect(reopenClient.request).toHaveBeenCalledWith(
      `/api/v1/support/tickets/${TICKET_ID}/reopen`,
      { method: "POST", json: { reason: "More help needed" } },
    );
  });

  it("drops trader-unsafe ticket and message metadata at the response boundary", async () => {
    const client = clientReturning(ticketDetail);

    const result = await getTraderTicket(TICKET_ID, client);

    expect(result).not.toHaveProperty("userId");
    expect(result).not.toHaveProperty("assignedAgentId");
    expect(result).not.toHaveProperty("teamId");
    expect(result.messages[0]).toEqual({
      id: ticketDetail.messages[0].id,
      authorType: "TRADER",
      body: ticketDetail.messages[0].body,
      createdAt: ticketDetail.messages[0].createdAt,
    });
    expect(result.messages[0]).not.toHaveProperty("authorId");
    expect(result.messages[0]).not.toHaveProperty("clientMessageId");
    expect(result.messages[0]).not.toHaveProperty("visibility");
  });

  it("fails closed if a trader detail response contains an internal note", async () => {
    const client = clientReturning({
      ...ticketDetail,
      messages: [
        {
          ...ticketDetail.messages[0],
          visibility: "INTERNAL_NOTE",
        },
      ],
    });

    await expect(getTraderTicket(TICKET_ID, client)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });

  it("fails closed for unsupported ticket status or message author contracts", async () => {
    const statusClient = clientReturning([{ ...ticket, status: "UNKNOWN" }]);
    const authorClient = clientReturning({
      ...ticketDetail,
      messages: [{ ...ticketDetail.messages[0], authorType: "ADMIN" }],
    });

    await expect(listTraderTickets(statusClient)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
    await expect(getTraderTicket(TICKET_ID, authorClient)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
});
