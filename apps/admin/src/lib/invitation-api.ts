import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin/invitations";

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AdminApiError(
      200,
      "INVALID_RESPONSE",
      "The service returned invalid invitation data.",
    );
  }
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new AdminApiError(
      200,
      "INVALID_RESPONSE",
      "The service returned invalid invitation data.",
    );
  }
  return value;
}

export interface InvitationSetup {
  readonly email: string;
  readonly totpSecret: string;
  readonly expiresAt: string;
}

export async function setupAdminInvitation(
  token: string,
  signal?: AbortSignal,
): Promise<InvitationSetup> {
  const row = object(
    await adminClient.request(`${API}/setup`, {
      method: "POST",
      json: { token },
      signal,
    }),
  );
  return {
    email: text(row["email"]),
    totpSecret: text(row["totpSecret"]),
    expiresAt: text(row["expiresAt"]),
  };
}

export async function completeAdminInvitation(input: {
  token: string;
  password: string;
  totpCode: string;
}): Promise<readonly string[]> {
  const row = object(await adminClient.request(`${API}/complete`, { method: "POST", json: input }));
  if (row["activated"] !== true || !Array.isArray(row["recoveryCodes"])) {
    throw new AdminApiError(
      200,
      "INVALID_RESPONSE",
      "The service returned invalid invitation data.",
    );
  }
  const codes: unknown[] = row["recoveryCodes"];
  if (codes.length === 0) {
    throw new AdminApiError(
      200,
      "INVALID_RESPONSE",
      "The service returned invalid invitation data.",
    );
  }
  return codes.map(text);
}
