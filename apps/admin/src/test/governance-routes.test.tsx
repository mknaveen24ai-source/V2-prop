import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminPermissions, managedAdmins, type AdminPermission } from "../lib/governance-api";
import { defaultHandler, installFetch, ok } from "./fixtures";

function open(path: string) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

const audit = {
  id: "81000000-0000-4000-8000-000000000001",
  actor: {
    id: "81000000-0000-4000-8000-000000000002",
    email: "owner@example.test",
    displayName: "Platform Owner",
    role: "SUPER_ADMIN",
  },
  action: "ADMIN_DISABLED",
  target: { type: "ADMIN_IDENTITY", id: "81000000-0000-4000-8000-000000000003" },
  reason: "Security review",
  before: { status: "ACTIVE" },
  after: { status: "SUSPENDED" },
  requestId: "request-1",
  correlationId: "correlation-1",
  success: true,
  timestamp: "2026-09-22T10:00:00.000Z",
};

const admin = {
  id: "81000000-0000-4000-8000-000000000003",
  email: "operator@example.test",
  displayName: "Risk Operator",
  role: "ADMIN",
  status: "ACTIVE",
  permissions: ["TRADER_360_READ"],
  twoFactorEnabled: true,
  tokenVersion: "2",
  createdAt: "2026-09-20T10:00:00.000Z",
  updatedAt: "2026-09-22T10:00:00.000Z",
};

const governance = {
  id: "81000000-0000-4000-8000-000000000004",
  requester: { id: "81000000-0000-4000-8000-000000000002", displayName: "Platform Owner" },
  actionType: "ADMIN_ACCESS_REVIEW",
  target: { type: "ADMIN_IDENTITY", id: admin.id },
  reason: "Review elevated access",
  payload: { proposedRole: "SUPER_ADMIN" },
  status: "REQUESTED",
  executionStatus: "NOT_STARTED",
  createdAt: "2026-09-22T10:00:00.000Z",
  approver: null,
  decisionReason: null,
  decisionAt: null,
};

describe("governance permission validation", () => {
  const reviewPermissions: AdminPermission[] = ["CHALLENGE_REVIEW_READ", "CHALLENGE_REVIEW_DECIDE"];

  it("includes both challenge review permissions in the assignable catalog", () => {
    expect(adminPermissions).toEqual(expect.arrayContaining(reviewPermissions));
  });

  it.each(reviewPermissions)("accepts an Admin record with %s", async (permission) => {
    installFetch(() =>
      ok({
        items: [{ ...admin, permissions: [permission] }],
        pagination: { limit: 50, offset: 0, hasMore: false },
      }),
    );
    expect((await managedAdmins()).items[0]?.permissions).toEqual([permission]);
  });

  it("accepts both review permissions alongside the existing catalog", async () => {
    installFetch(() =>
      ok({
        items: [{ ...admin, permissions: adminPermissions }],
        pagination: { limit: 50, offset: 0, hasMore: false },
      }),
    );
    expect((await managedAdmins()).items[0]).toEqual({ ...admin, permissions: adminPermissions });
  });

  it("still rejects unknown permissions alongside valid grants", async () => {
    installFetch(() =>
      ok({
        items: [{ ...admin, permissions: [...reviewPermissions, "UNKNOWN_PERMISSION"] }],
        pagination: { limit: 50, offset: 0, hasMore: false },
      }),
    );
    await expect(managedAdmins()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});

describe("governance Admin routes", () => {
  it("renders searchable immutable audit detail", async () => {
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/audit")) {
        return ok({ items: [audit], pagination: { limit: 50, offset: 0, hasMore: false } });
      }
      return defaultHandler(url);
    });
    open("/audit");
    expect(await screen.findByRole("heading", { name: "Admin audit" })).toBeInTheDocument();
    expect(await screen.findByText("ADMIN DISABLED")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Inspect evidence"));
    expect(screen.getByText(/Security review/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Audit action"), {
      target: { value: "ADMIN_DISABLED" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Search audit" }));
    await waitFor(() =>
      expect(calls.some((call) => call.url.searchParams.get("action") === "ADMIN_DISABLED")).toBe(
        true,
      ),
    );
  });

  it("reauthenticates before creating an Admin invitation", async () => {
    document.cookie = `pf_csrf=${"c".repeat(32)}`;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/admin-users")) {
        return url.search
          ? ok({ items: [admin], pagination: { limit: 50, offset: 0, hasMore: false } })
          : ok({ adminId: "new-admin", status: "INVITED", invitationQueued: true });
      }
      if (url.pathname.endsWith("/auth/reauth"))
        return ok({
          reauthenticated: true,
          scope: "ADMIN_IDENTITY_MANAGEMENT",
          proof: "proof-1",
          expiresAt: "2026-09-22T10:05:00.000Z",
        });
      return defaultHandler(url);
    });
    open("/admin-users");
    expect(await screen.findByText("Risk Operator")).toBeInTheDocument();
    for (const name of ["CHALLENGE REVIEW READ", "CHALLENGE REVIEW DECIDE"]) {
      const checkbox = screen.getByRole("checkbox", { name });
      expect(checkbox).not.toBeChecked();
      fireEvent.click(checkbox);
    }
    fireEvent.change(screen.getByLabelText("New Admin display name"), {
      target: { value: "New Operator" },
    });
    fireEvent.change(screen.getByLabelText("New Admin email"), {
      target: { value: "new@example.test" },
    });
    fireEvent.change(screen.getByLabelText("Admin creation reason"), {
      target: { value: "Add coverage" },
    });
    fireEvent.change(screen.getByLabelText("Current Admin password"), {
      target: { value: "current-password" },
    });
    fireEvent.change(screen.getByLabelText("Current Admin authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create invitation" }));
    expect(await screen.findByText(/invitation created/i)).toBeInTheDocument();
    const create = calls.find(
      (call) => call.url.pathname.endsWith("/admin-users") && call.init.method === "POST",
    );
    expect((create?.init.headers as Headers).get("x-admin-reauth-proof")).toBe("proof-1");
    expect(JSON.parse(create?.init.body as string)).toMatchObject({
      role: "ADMIN",
      permissions: ["TRADER_360_READ", "CHALLENGE_REVIEW_READ", "CHALLENGE_REVIEW_DECIDE"],
    });
  });

  it("assigns review permissions to a scoped Admin and renders the refreshed record", async () => {
    document.cookie = `pf_csrf=${"e".repeat(32)}`;
    let currentAdmin = admin;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/admin-users"))
        return ok({ items: [currentAdmin], pagination: { limit: 50, offset: 0, hasMore: false } });
      if (url.pathname.endsWith("/auth/reauth"))
        return ok({
          reauthenticated: true,
          scope: "ADMIN_IDENTITY_MANAGEMENT",
          proof: "proof-review",
        });
      if (url.pathname.endsWith(`/admin-users/${admin.id}/access`)) {
        currentAdmin = {
          ...admin,
          permissions: ["TRADER_360_READ", "CHALLENGE_REVIEW_READ", "CHALLENGE_REVIEW_DECIDE"],
        };
        return ok(currentAdmin);
      }
      return defaultHandler(url);
    });
    open("/admin-users");
    expect(await screen.findByText("Risk Operator")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Access" }));
    for (const name of ["CHALLENGE REVIEW READ", "CHALLENGE REVIEW DECIDE"]) {
      const checkboxes = screen.getAllByRole("checkbox", { name });
      expect(checkboxes).toHaveLength(2);
      expect(checkboxes[1]).not.toBeChecked();
      fireEvent.click(checkboxes[1]!);
    }
    fireEvent.change(screen.getByLabelText("Admin action reason"), {
      target: { value: "Grant challenge review coverage" },
    });
    fireEvent.change(screen.getByLabelText("Current Admin password"), {
      target: { value: "current-password" },
    });
    fireEvent.change(screen.getByLabelText("Current Admin authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save access" }));
    expect(await screen.findByText(/Admin role and permissions updated/)).toBeInTheDocument();
    const update = calls.find((call) => call.init.method === "PATCH");
    expect(JSON.parse(update?.init.body as string)).toEqual({
      role: "ADMIN",
      permissions: currentAdmin.permissions,
      reason: "Grant challenge review coverage",
    });
    expect((update?.init.headers as Headers).get("x-admin-reauth-proof")).toBe("proof-review");
    expect((update?.init.headers as Headers).get("x-csrf-token")).toBe("e".repeat(32));
    expect(
      await screen.findByText(
        currentAdmin.permissions.map((item) => item.replaceAll("_", " ")).join(", "),
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/INVALID_RESPONSE/)).not.toBeInTheDocument();
  }, 10_000);

  it("shows pending four-eyes requests and sends an approval with fresh reauth", async () => {
    document.cookie = `pf_csrf=${"d".repeat(32)}`;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/governance"))
        return ok({ items: [governance], pagination: { limit: 50, offset: 0, hasMore: false } });
      if (url.pathname.endsWith("/auth/reauth"))
        return ok({
          reauthenticated: true,
          scope: "ADMIN_GOVERNANCE_DECISION",
          proof: "proof-2",
          expiresAt: "2026-09-22T10:05:00.000Z",
        });
      if (url.pathname.endsWith("/decision"))
        return ok({ id: governance.id, status: "APPROVED", executionStatus: "AWAITING_EXECUTION" });
      return defaultHandler(url);
    });
    open("/governance");
    expect(await screen.findByText("Review elevated access")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Governance current password"), {
      target: { value: "current-password" },
    });
    fireEvent.change(screen.getByLabelText("Governance authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.change(screen.getByLabelText("Governance decision reason"), {
      target: { value: "Independent review complete" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/approval remains awaiting/i)).toBeInTheDocument();
    const decision = calls.find((call) => call.url.pathname.endsWith("/decision"));
    expect((decision?.init.headers as Headers).get("x-admin-reauth-proof")).toBe("proof-2");
  });
});
