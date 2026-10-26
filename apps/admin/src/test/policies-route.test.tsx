import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok } from "./fixtures";

const published = "00000000-0000-4000-8000-000000000041";
const payoutDraft = "00000000-0000-4000-8000-000000000045";
const draft = "00000000-0000-4000-8000-000000000042";
const legacy = "00000000-0000-4000-8000-000000000043";
const timestamp = "2026-09-20T10:00:00.000Z";
const hash = "a".repeat(64);

function open(path = "/policies") {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
function requestBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}
function row(overrides: Record<string, unknown>) {
  return {
    id: published,
    documentType: "TERMS",
    version: "2026-10",
    title: "Terms of Service",
    contentSha256: hash,
    publishedAt: timestamp,
    effectiveAt: timestamp,
    createdAt: timestamp,
    legacy: false,
    status: "PUBLISHED",
    createdByAdminId: null,
    acceptanceCount: "12",
    ...overrides,
  };
}
const rows = [
  row({}),
  row({
    id: draft,
    version: "2026-11-draft",
    title: "Terms draft",
    publishedAt: null,
    effectiveAt: null,
    status: "DRAFT",
    acceptanceCount: "0",
  }),
  row({
    id: legacy,
    version: "legacy-unversioned",
    title: "Terms (accepted before versioning)",
    legacy: true,
    acceptanceCount: "340",
  }),
  row({
    id: payoutDraft,
    documentType: "PAYOUT",
    version: "2026-11-payout",
    title: "Payout draft",
    publishedAt: null,
    effectiveAt: null,
    status: "DRAFT",
    acceptanceCount: "0",
  }),
];
const contents: Record<string, string> = {
  [published]: "Published wording.\n\nSecond paragraph.",
  [draft]: "Draft wording <script>alert(1)</script>",
};

function install() {
  return installFetch((url, init) => {
    if (url.pathname.endsWith("/auth/sessions")) return ok([adminSession]);
    if (url.pathname.endsWith("/policies") && (init.method ?? "GET") === "GET") {
      const type = url.searchParams.get("type");
      return ok(rows.filter((entry) => entry.documentType === type));
    }
    if (url.pathname.endsWith("/policies") && init.method === "POST")
      return ok({ ...rows[1], id: "00000000-0000-4000-8000-000000000044" });
    const id = /\/policies\/([0-9a-f-]{36})(\/publish)?$/.exec(url.pathname);
    if (id !== null && init.method === "POST") return ok({ id: id[1] });
    if (id !== null && init.method === "DELETE") return ok({ id: id[1], discarded: true });
    if (id !== null) {
      const match = rows.find((entry) => entry.id === id[1]);
      return match
        ? ok({ ...match, content: contents[match.id] ?? "Placeholder." })
        : fail(404, "POLICY_DOCUMENT_NOT_FOUND", "Policy was not found");
    }
    return fail(404, "NOT_FOUND", "Not found");
  });
}
const send = (calls: ReturnType<typeof install>["calls"], method: string, suffix: string) =>
  calls.find(({ url, init }) => init.method === method && url.pathname.endsWith(suffix));

describe("Admin legal documents (L-01, L-03)", () => {
  it("is reachable from the navigation and says drafts stay marked for legal review", async () => {
    install();
    open();
    expect(await screen.findByRole("heading", { name: "Legal documents" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Legal documents" })).toHaveAttribute(
      "href",
      "/policies",
    );
    expect(screen.getByText("DRAFT — REQUIRES LEGAL REVIEW")).toBeInTheDocument();
  });

  it("lists the versions of the chosen document with status, acceptance counts and hash", async () => {
    const { calls } = install();
    open();
    expect(await screen.findByRole("button", { name: "Open version 2026-10" })).toBeInTheDocument();
    expect(calls.some(({ url }) => url.search === "?type=TERMS")).toBe(true);
    const rowOf = (version: string) =>
      screen.getByRole("button", { name: `Open version ${version}` }).closest("tr")!;
    expect(within(rowOf("2026-10")).getByText("Published")).toBeInTheDocument();
    expect(within(rowOf("2026-10")).getByText("12")).toBeInTheDocument();
    expect(within(rowOf("2026-11-draft")).getByText("Draft")).toBeInTheDocument();
    expect(
      within(rowOf("legacy-unversioned")).getByText("Placeholder (before versioning)"),
    ).toBeInTheDocument();
    expect(within(rowOf("legacy-unversioned")).getByText("340")).toBeInTheDocument();
    expect(screen.getAllByText("aaaaaaaaaaaa…").length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Document type"), { target: { value: "REFUND" } });
    await waitFor(() => expect(calls.some(({ url }) => url.search === "?type=REFUND")).toBe(true));
    expect(await screen.findByText(/No version of this document exists yet/)).toBeInTheDocument();
  });

  it("shows a published version as plain text with no publish or discard controls", async () => {
    install();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-10" }));
    const text = await screen.findByLabelText("Policy text");
    expect(text).toHaveTextContent("Published wording.");
    expect(text).toHaveTextContent("Second paragraph.");
    expect(screen.queryByRole("button", { name: "Publish version" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Discard draft" })).not.toBeInTheDocument();
  });

  it("renders policy text as text, never as markup", async () => {
    install();
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-11-draft" }));
    const text = await screen.findByLabelText("Policy text");
    expect(text).toHaveTextContent("Draft wording <script>alert(1)</script>");
    expect(text.querySelector("script")).toBeNull();
  });

  describe("drafts", () => {
    it.each([
      ["has a space", "bad label"],
      ["starts with a dash", "-2026"],
      ["is the reserved placeholder label", "legacy-unversioned"],
    ])("will not save a version label that %s", async (_label, version) => {
      const { calls } = install();
      open();
      await screen.findByRole("button", { name: "Open version 2026-10" });
      const form = screen.getByRole("form", { name: "New policy draft" });
      fireEvent.change(within(form).getByLabelText("Version label"), {
        target: { value: version },
      });
      fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Terms" } });
      fireEvent.change(within(form).getByLabelText("Text"), { target: { value: "Wording" } });
      fireEvent.click(within(form).getByRole("button", { name: "Save draft" }));
      expect(await within(form).findByText(/The version label uses letters/)).toBeInTheDocument();
      expect(send(calls, "POST", "/policies")).toBeUndefined();
    });

    it("saves a draft with exactly the fields the API accepts", async () => {
      const { calls } = install();
      open();
      await screen.findByRole("button", { name: "Open version 2026-10" });
      const form = screen.getByRole("form", { name: "New policy draft" });
      fireEvent.change(within(form).getByLabelText("Draft document type"), {
        target: { value: "REFUND" },
      });
      fireEvent.change(within(form).getByLabelText("Version label"), {
        target: { value: "2026-11" },
      });
      fireEvent.change(within(form).getByLabelText("Title"), {
        target: { value: " Refund Policy " },
      });
      fireEvent.change(within(form).getByLabelText("Text"), {
        target: { value: "Line one\n\nLine two" },
      });
      fireEvent.click(within(form).getByRole("button", { name: "Save draft" }));
      await waitFor(() => expect(send(calls, "POST", "/policies")).toBeDefined());
      expect(requestBody(send(calls, "POST", "/policies")!.init)).toEqual({
        documentType: "REFUND",
        version: "2026-11",
        title: "Refund Policy",
        content: "Line one\n\nLine two",
      });
      expect(await screen.findByText(/Draft saved/)).toBeInTheDocument();
    });

    it("explains the re-acceptance consequence only for documents that block (D-09)", async () => {
      install();
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-11-draft" }));
      expect(await screen.findByText(/Every trader must accept this version/)).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText("Document type"), { target: { value: "PAYOUT" } });
      fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-11-payout" }));
      expect(await screen.findByText(/Payout Terms are shown on their page/)).toBeInTheDocument();
      expect(screen.queryByText(/Every trader must accept this version/)).not.toBeInTheDocument();
    });

    it("needs the confirmation before publishing, then publishes immediately", async () => {
      const { calls } = install();
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-11-draft" }));
      const form = await screen.findByRole("form", { name: "Publish this version" });
      fireEvent.click(within(form).getByRole("button", { name: "Publish version" }));
      expect(
        await within(form).findByText(/Confirm that this text is reviewed/),
      ).toBeInTheDocument();
      expect(send(calls, "POST", `/policies/${draft}/publish`)).toBeUndefined();
      fireEvent.click(within(form).getByLabelText(/I have reviewed this text/));
      fireEvent.click(within(form).getByRole("button", { name: "Publish version" }));
      await waitFor(() => expect(send(calls, "POST", `/policies/${draft}/publish`)).toBeDefined());
      expect(requestBody(send(calls, "POST", `/policies/${draft}/publish`)!.init)).toEqual({});
      expect(await screen.findByText("Version published.")).toBeInTheDocument();
    });

    it("sends a future effective date as ISO time and refuses a past one", async () => {
      const { calls } = install();
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-11-draft" }));
      const form = await screen.findByRole("form", { name: "Publish this version" });
      fireEvent.click(within(form).getByLabelText(/I have reviewed this text/));
      fireEvent.change(within(form).getByLabelText(/Effective from/), {
        target: { value: "2020-01-01T10:00" },
      });
      fireEvent.click(within(form).getByRole("button", { name: "Publish version" }));
      expect(
        await within(form).findByText(/must be valid and not in the past/),
      ).toBeInTheDocument();
      expect(send(calls, "POST", `/policies/${draft}/publish`)).toBeUndefined();
      fireEvent.change(within(form).getByLabelText(/Effective from/), {
        target: { value: "2099-01-01T10:00" },
      });
      fireEvent.click(within(form).getByRole("button", { name: "Publish version" }));
      await waitFor(() => expect(send(calls, "POST", `/policies/${draft}/publish`)).toBeDefined());
      const body = requestBody(send(calls, "POST", `/policies/${draft}/publish`)!.init);
      expect(body["effectiveAt"]).toBe(new Date("2099-01-01T10:00").toISOString());
    });

    it("discards a draft", async () => {
      const { calls } = install();
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-11-draft" }));
      fireEvent.click(await screen.findByRole("button", { name: "Discard draft" }));
      await waitFor(() => expect(send(calls, "DELETE", `/policies/${draft}`)).toBeDefined());
      expect(await screen.findByText("Draft discarded.")).toBeInTheDocument();
    });

    it("shows the server's reason when an action is refused", async () => {
      installFetch((url, init) => {
        if (url.pathname.endsWith("/auth/sessions")) return ok([adminSession]);
        if (url.pathname.endsWith("/policies") && (init.method ?? "GET") === "GET") return ok(rows);
        if (url.pathname.endsWith(`/policies/${draft}/publish`))
          return fail(409, "POLICY_ALREADY_PUBLISHED", "This version is already published.");
        return ok({ ...rows[1], content: "Draft wording" });
      });
      open();
      fireEvent.click(await screen.findByRole("button", { name: "Open version 2026-11-draft" }));
      const form = await screen.findByRole("form", { name: "Publish this version" });
      fireEvent.click(within(form).getByLabelText(/I have reviewed this text/));
      fireEvent.click(within(form).getByRole("button", { name: "Publish version" }));
      expect(
        await screen.findByText(/Action not confirmed: This version is already published\./),
      ).toBeInTheDocument();
    });
  });
});
