import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { PrivacyRoute } from "../routes/privacy-route";
import {
  failure,
  installDay42Fetch,
  requestJson,
  requestPath,
  success,
} from "./day42-test-fixtures";

const EXPORT_ID = "40000000-0000-4000-8000-000000000001";
const readyExport = {
  id: EXPORT_ID,
  status: "READY",
  requestedAt: "2026-10-20T10:00:00.000Z",
  readyAt: "2026-10-20T10:05:00.000Z",
  expiresAt: "2026-10-27T10:05:00.000Z",
  downloadCount: 0,
  failureCode: null,
};

function renderPrivacy() {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={["/app/profile/privacy"]}>
          <Routes>
            <Route path="/app/profile/privacy" element={<PrivacyRoute />} />
            <Route path="/login" element={<h1>Login destination</h1>} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  document.cookie = "pf_csrf=privacy-csrf-proof; path=/";
});

describe("L-02 trader privacy page", () => {
  it("lists exports with a download link only for a ready one, and shows the account navigation", async () => {
    installDay42Fetch({
      "GET /api/v1/privacy/exports": success([
        readyExport,
        {
          ...readyExport,
          id: "40000000-0000-4000-8000-000000000002",
          status: "EXPIRED",
          expiresAt: "2026-10-01T00:00:00.000Z",
        },
      ]),
      "GET /api/v1/privacy/erasure": success(null),
    });
    renderPrivacy();

    expect(await screen.findByRole("heading", { name: "Your data" })).toBeVisible();
    const list = await screen.findByRole("list", { name: "Your data exports" });
    const links = within(list).getAllByRole("link", { name: /download zip/i });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute(
      "href",
      expect.stringContaining(`/privacy/exports/${EXPORT_ID}/download`),
    );
    expect(within(list).getByText(/link has expired and the file was deleted/i)).toBeVisible();
    const navigation = screen.getByRole("navigation", { name: "Profile, security, and support" });
    expect(within(navigation).getByRole("link", { name: /your data/i })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("requests an export with the password and refreshes the list", async () => {
    const user = userEvent.setup();
    let body: unknown;
    let requested = false;
    installDay42Fetch({
      "GET /api/v1/privacy/exports": () =>
        success(
          requested
            ? [{ ...readyExport, status: "REQUESTED", readyAt: null, expiresAt: null }]
            : [],
        ),
      "GET /api/v1/privacy/erasure": success(null),
      "POST /api/v1/privacy/exports": (_input, init) => {
        body = requestJson(init);
        requested = true;
        return success({ ...readyExport, status: "REQUESTED", readyAt: null, expiresAt: null });
      },
    });
    renderPrivacy();

    await user.type(
      await screen.findByLabelText("Password to confirm the export"),
      "correct-horse",
    );
    await user.click(screen.getByRole("button", { name: "Request export" }));

    expect(await screen.findByText(/Export requested\./)).toBeVisible();
    expect(body).toEqual({ password: "correct-horse" });
    expect(await screen.findByText(/Being prepared/)).toBeVisible();
  });

  it("explains a refusal in words and never claims the export was requested", async () => {
    const user = userEvent.setup();
    installDay42Fetch({
      "GET /api/v1/privacy/exports": success([]),
      "GET /api/v1/privacy/erasure": success(null),
      "POST /api/v1/privacy/exports": failure(409, "PRIVACY_PASSWORD_REENTRY_REQUIRED"),
    });
    renderPrivacy();
    await user.type(await screen.findByLabelText("Password to confirm the export"), "wrong");
    await user.click(screen.getByRole("button", { name: "Request export" }));

    expect(await screen.findByText(/The password was not correct/)).toBeVisible();
    expect(screen.queryByText(/Export requested\./)).not.toBeInTheDocument();
  });

  it("sends an erasure request with the password and note, then shows it is waiting for an administrator", async () => {
    const user = userEvent.setup();
    let body: unknown;
    let sent = false;
    installDay42Fetch({
      "GET /api/v1/privacy/exports": success([]),
      "GET /api/v1/privacy/erasure": () =>
        success(
          sent
            ? {
                id: "50000000-0000-4000-8000-000000000001",
                status: "REQUESTED",
                requestedAt: "2026-10-26T09:00:00.000Z",
                completedAt: null,
              }
            : null,
        ),
      "POST /api/v1/privacy/erasure": (_input, init) => {
        body = requestJson(init);
        sent = true;
        return success({
          id: "50000000-0000-4000-8000-000000000001",
          status: "REQUESTED",
          requestedAt: "2026-10-26T09:00:00.000Z",
        });
      },
    });
    renderPrivacy();

    const card = (await screen.findByText("Delete your personal data")).closest(
      "[data-slot='card']",
    ) as HTMLElement;
    await user.type(within(card).getByLabelText(/Anything we should know/), "Please delete");
    await user.type(
      within(card).getByLabelText("Password to confirm the deletion"),
      "correct-horse",
    );
    await user.click(within(card).getByRole("button", { name: "Request deletion" }));

    expect(await screen.findByText(/waiting for an administrator/)).toBeVisible();
    expect(body).toEqual({ password: "correct-horse", note: "Please delete" });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Request deletion" })).not.toBeInTheDocument(),
    );
  });

  it("states what is kept and that deletion cannot be undone", async () => {
    installDay42Fetch({
      "GET /api/v1/privacy/exports": success([]),
      "GET /api/v1/privacy/erasure": success(null),
    });
    renderPrivacy();
    expect(
      await screen.findByText(/Financial records .* are kept, without your identity/),
    ).toBeVisible();
    expect(screen.getByText(/This cannot be undone\./)).toBeVisible();
  });

  it("sends the trader to sign in when the session is gone", async () => {
    installDay42Fetch({
      "GET /api/v1/privacy/exports": failure(401, "AUTHENTICATION_REQUIRED"),
      "GET /api/v1/privacy/erasure": failure(401, "AUTHENTICATION_REQUIRED"),
    });
    renderPrivacy();
    expect(await screen.findByRole("heading", { name: "Login destination" })).toBeVisible();
    expect(requestPath("/api/v1/privacy/exports")).toBe("/api/v1/privacy/exports");
  });
});
