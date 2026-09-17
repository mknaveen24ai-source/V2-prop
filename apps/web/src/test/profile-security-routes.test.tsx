import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import {
  currentTrader,
  failure,
  installDay42Fetch,
  profile,
  requestJson,
  requestPath,
  renderDay42Route,
  SECOND_SESSION_ID,
  SESSION_ID,
  sessions,
  success,
} from "./day42-test-fixtures";

beforeEach(() => {
  document.cookie = "pf_csrf=day42-csrf-proof; path=/";
});

describe("Day 42 profile", () => {
  it("renders an intentional profile loading state", () => {
    installDay42Fetch({
      "GET /api/v1/me/profile": () => new Promise<Response>(() => undefined),
    });
    renderDay42Route("/app/profile");

    expect(screen.getByLabelText("Loading profile")).toHaveAttribute("aria-busy", "true");
    expect(document.body).not.toHaveTextContent(/undefined|null|NaN/);
  });

  it("loads the backend profile and keeps email read-only", async () => {
    installDay42Fetch();
    renderDay42Route("/app/profile");

    expect(await screen.findByLabelText("First name")).toHaveValue("Avery");
    expect(screen.getByRole("heading", { name: "Profile" })).toBeVisible();
    expect(screen.getByLabelText("Last name")).toHaveValue("Stone");
    expect(screen.getByLabelText("Country code")).toHaveValue("IN");
    expect(screen.queryByRole("textbox", { name: /email/i })).not.toBeInTheDocument();
    expect(screen.getAllByText("avery@example.test").length).toBeGreaterThan(0);
  });

  it("submits only changed profile fields and waits for the authoritative response", async () => {
    const user = userEvent.setup();
    let patchBody: unknown;
    let patchHeaders: Headers | undefined;
    installDay42Fetch({
      "PATCH /api/v1/me/profile": (_input, init) => {
        patchBody = requestJson(init);
        patchHeaders = new Headers(init?.headers);
        return success({
          ...profile,
          profile: { ...profile.profile, firstName: "Ava" },
        });
      },
    });
    renderDay42Route("/app/profile");

    const firstName = await screen.findByLabelText("First name");
    await user.clear(firstName);
    await user.type(firstName, "Ava");
    await user.click(screen.getByRole("button", { name: "Save profile" }));

    expect(await screen.findByText("Profile updated.")).toBeVisible();
    expect(firstName).toHaveValue("Ava");
    expect(patchBody).toEqual({ firstName: "Ava" });
    expect(patchHeaders?.get("x-csrf-token")).toBe("day42-csrf-proof");
  });

  it("associates profile validation guidance and does not call the mutation", async () => {
    const user = userEvent.setup();
    const fetchSpy = installDay42Fetch();
    renderDay42Route("/app/profile");

    const firstName = await screen.findByLabelText("First name");
    await user.clear(firstName);
    await user.click(screen.getByRole("button", { name: "Save profile" }));

    expect(await screen.findByText("Enter your first name.")).toBeVisible();
    expect(firstName).toHaveAttribute("aria-invalid", "true");
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "PATCH")).toHaveLength(0);
  });

  it("maps backend field validation without replacing form values", async () => {
    const user = userEvent.setup();
    installDay42Fetch({
      "PATCH /api/v1/me/profile": failure(400, "VALIDATION_FAILED", [
        { path: "firstName", code: "too_small" },
      ]),
    });
    renderDay42Route("/app/profile");

    const firstName = await screen.findByLabelText("First name");
    await user.clear(firstName);
    await user.type(firstName, "Ava");
    await user.click(screen.getByRole("button", { name: "Save profile" }));

    expect(await screen.findByText("Review your first name.")).toBeVisible();
    expect(firstName).toHaveValue("Ava");
  });

  it("renders a recoverable profile server failure", async () => {
    installDay42Fetch({ "GET /api/v1/me/profile": failure(503, "INTERNAL_ERROR") });
    renderDay42Route("/app/profile");

    expect(await screen.findByText("Profile unavailable")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
  });

  it("keeps a 403 in-page instead of treating it as logout", async () => {
    installDay42Fetch({ "GET /api/v1/me/profile": failure(403, "SURFACE_DENIED") });
    renderDay42Route("/app/profile");

    expect(await screen.findByText(/not permitted to access this profile/i)).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Login destination" })).not.toBeInTheDocument();
  });
});

describe("Day 42 security and sessions", () => {
  it("loads the security overview and backend-provided activity", async () => {
    installDay42Fetch();
    renderDay42Route("/app/profile/security");

    expect(await screen.findByText("Logout All")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Security" })).toBeVisible();
    expect(screen.getAllByText(/2 active/).length).toBeGreaterThan(0);
  });

  it("shows a sessions loading state independently", async () => {
    installDay42Fetch({
      "GET /api/v1/auth/sessions": () => new Promise<Response>(() => undefined),
    });
    renderDay42Route("/app/profile/security");

    expect(await screen.findByLabelText("Loading sessions")).toHaveAttribute("aria-busy", "true");
  });

  it("renders only session metadata supplied by the backend", async () => {
    installDay42Fetch();
    renderDay42Route("/app/profile/security");

    expect(await screen.findByText("desk-primary")).toBeVisible();
    expect(screen.getByText("Browser metadata supplied by API")).toBeVisible();
    expect(screen.getByText("203.0.113.11")).toBeVisible();
    expect(screen.getAllByText("Not provided").length).toBeGreaterThan(0);
  });

  it("renders a backend-authoritative empty sessions state", async () => {
    installDay42Fetch({ "GET /api/v1/auth/sessions": success([]) });
    renderDay42Route("/app/profile/security");

    expect(await screen.findByText("No session records")).toBeVisible();
    expect(screen.getByText(/returned no session metadata/i)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Revoke" })).not.toBeInTheDocument();
  });

  it("does not invent a current-session marker when only one record exists", async () => {
    installDay42Fetch({ "GET /api/v1/auth/sessions": success([sessions[0]]) });
    renderDay42Route("/app/profile/security");

    expect(await screen.findByText(SESSION_ID)).toBeVisible();
    expect(screen.getByText(/does not mark which record belongs to this browser/i)).toBeVisible();
    expect(document.body).not.toHaveTextContent(/current session/i);
  });

  it("preserves DELETE success and refreshes the session list authoritatively", async () => {
    const user = userEvent.setup();
    let listCalls = 0;
    const fetchSpy = installDay42Fetch({
      "GET /api/v1/auth/sessions": () => {
        listCalls += 1;
        return success(listCalls === 1 ? sessions : [sessions[1]]);
      },
    });
    renderDay42Route("/app/profile/security");

    const revokeButtons = await screen.findAllByRole("button", { name: "Revoke" });
    await user.click(revokeButtons[0]!);
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke this session?" });
    await user.click(within(dialog).getByRole("button", { name: "Revoke session" }));

    await waitFor(() => expect(screen.queryByText(SESSION_ID)).not.toBeInTheDocument());
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(screen.getByText(SECOND_SESSION_ID)).toBeVisible();
    expect(screen.getByText("Session revoked.")).toBeInTheDocument();
    const revokeCall = fetchSpy.mock.calls.find(
      ([input, init]) => requestPath(input).endsWith(SESSION_ID) && init?.method === "DELETE",
    );
    expect(revokeCall).toBeDefined();
    expect(new Headers(revokeCall?.[1]?.headers).get("x-csrf-token")).toBe("day42-csrf-proof");
  });

  it("keeps the revoke dialog open with recovery guidance on failure", async () => {
    const user = userEvent.setup();
    installDay42Fetch({
      [`DELETE /api/v1/auth/sessions/${SESSION_ID}`]: failure(503, "INTERNAL_ERROR"),
    });
    renderDay42Route("/app/profile/security");

    const revokeButtons = await screen.findAllByRole("button", { name: "Revoke" });
    await user.click(revokeButtons[0]!);
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke this session?" });
    await user.click(within(dialog).getByRole("button", { name: "Revoke session" }));

    expect(await within(dialog).findByText("Session not revoked")).toBeVisible();
    expect(dialog).toBeVisible();
    expect(screen.getAllByText(SESSION_ID)).toHaveLength(2);
    expect(within(dialog).getByRole("button", { name: "Revoke session" })).toBeEnabled();
    expect(screen.queryByText("Session revoked.")).not.toBeInTheDocument();
  });

  it("preserves confirmed revoke success when the session refresh fails", async () => {
    const user = userEvent.setup();
    let listCalls = 0;
    installDay42Fetch({
      "GET /api/v1/auth/sessions": () => {
        listCalls += 1;
        if (listCalls === 1) return success(sessions);
        if (listCalls === 2) return failure(503, "INTERNAL_ERROR");
        return success([sessions[1]]);
      },
    });
    renderDay42Route("/app/profile/security");

    const revokeButtons = await screen.findAllByRole("button", { name: "Revoke" });
    await user.click(revokeButtons[0]!);
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke this session?" });
    await user.click(within(dialog).getByRole("button", { name: "Revoke session" }));

    expect(
      await screen.findByText("Session revoked, but session list could not be refreshed."),
    ).toBeVisible();
    expect(dialog).not.toBeInTheDocument();
    expect(screen.queryByText(SESSION_ID)).not.toBeInTheDocument();
    expect(screen.getByText(SECOND_SESSION_ID)).toBeVisible();
    expect(screen.queryByText("Session not revoked")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry session list refresh" }));
    await waitFor(() =>
      expect(
        screen.queryByText("Session revoked, but session list could not be refreshed."),
      ).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(SESSION_ID)).not.toBeInTheDocument();
    expect(listCalls).toBe(3);
  });

  it("does not remove a session before the DELETE succeeds", async () => {
    const user = userEvent.setup();
    let resolveDelete: ((response: Response) => void) | undefined;
    const pendingDelete = new Promise<Response>((resolve) => {
      resolveDelete = resolve;
    });
    installDay42Fetch({
      [`DELETE /api/v1/auth/sessions/${SESSION_ID}`]: () => pendingDelete,
    });
    renderDay42Route("/app/profile/security");

    const revokeButtons = await screen.findAllByRole("button", { name: "Revoke" });
    await user.click(revokeButtons[0]!);
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke this session?" });
    await user.click(within(dialog).getByRole("button", { name: "Revoke session" }));

    expect(screen.getAllByText(SESSION_ID)).toHaveLength(2);
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole("button", { name: /Revoking…/ })).toBeDisabled();

    if (resolveDelete === undefined) throw new Error("DELETE resolver was not initialized");
    resolveDelete(success({ revoked: true }));
    await waitFor(() => expect(screen.queryByText(SESSION_ID)).not.toBeInTheDocument());
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it("logs out all sessions only after backend confirmation", async () => {
    const user = userEvent.setup();
    installDay42Fetch();
    renderDay42Route("/app/profile/security");

    await screen.findByRole("heading", { name: "Security" });
    await user.click(screen.getByRole("button", { name: "Log out all devices" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Log out every trader session?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Log out all devices" }));

    expect(await screen.findByRole("heading", { name: "Login destination" })).toBeVisible();
  });

  it("does not pretend logout-all succeeded when the backend fails", async () => {
    const user = userEvent.setup();
    installDay42Fetch({
      "POST /api/v1/auth/logout-all": failure(503, "INTERNAL_ERROR"),
    });
    renderDay42Route("/app/profile/security");

    await screen.findByRole("heading", { name: "Security" });
    await user.click(screen.getByRole("button", { name: "Log out all devices" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Log out every trader session?",
    });
    await user.click(within(dialog).getByRole("button", { name: "Log out all devices" }));

    expect(await within(dialog).findByText("Sessions remain active")).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Login destination" })).not.toBeInTheDocument();
  });

  it("redirects when revoking the current browser makes the follow-up request return 401", async () => {
    const user = userEvent.setup();
    let listCalls = 0;
    installDay42Fetch({
      "GET /api/v1/auth/sessions": () => {
        listCalls += 1;
        return listCalls === 1 ? success([sessions[0]]) : failure(401, "SESSION_INVALID");
      },
    });
    renderDay42Route("/app/profile/security");

    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke this session?" });
    await user.click(within(dialog).getByRole("button", { name: "Revoke session" }));

    expect(await screen.findByRole("heading", { name: "Login destination" })).toBeVisible();
  });

  it("never renders or stores token material", async () => {
    window.localStorage.setItem("unrelated", "preserved");
    window.sessionStorage.setItem("unrelated", "preserved");
    document.cookie = "pf_trader_access=access-secret; path=/";
    document.cookie = "pf_trader_refresh=refresh-secret; path=/";
    installDay42Fetch({ "GET /api/v1/me": success(currentTrader) });
    renderDay42Route("/app/profile/security");

    await screen.findByRole("heading", { name: "Security" });
    expect(document.body).not.toHaveTextContent(/access-secret|refresh-secret|pf_trader_access/i);
    expect(window.localStorage.getItem("pf_trader_access")).toBeNull();
    expect(window.sessionStorage.getItem("pf_trader_refresh")).toBeNull();
    expect(window.localStorage.getItem("unrelated")).toBe("preserved");
  });
});
