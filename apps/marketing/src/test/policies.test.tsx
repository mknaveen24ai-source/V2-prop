import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { snapshotFromViews } from "../../scripts/sync-policies.mjs";
import { App } from "../app";
import {
  POLICY_TYPES,
  parsePolicySnapshot,
  publishedPolicy,
  type PolicyType,
  type PublishedPolicy,
} from "../data/policies";
import type * as PoliciesModule from "../data/policies";
import { publicPages } from "../data/site";

vi.mock("../data/policies", async (importOriginal) => {
  const actual = await importOriginal<typeof PoliciesModule>();
  return { ...actual, publishedPolicy: vi.fn(actual.publishedPolicy) };
});

const content = "First paragraph.\nSecond line of it.\n\nSecond paragraph <b>not markup</b>.";
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const entry = (overrides: Record<string, unknown> = {}) => ({
  version: "2026-11",
  title: "Terms of Service",
  content,
  contentSha256: sha(content),
  publishedAt: "2026-10-30T09:00:00.000Z",
  effectiveAt: "2026-11-15T00:00:00.000Z",
  history: [
    { version: "2026-11", effectiveAt: "2026-11-15T00:00:00.000Z" },
    { version: "2026-10", effectiveAt: "2026-10-01T00:00:00.000Z" },
  ],
  ...overrides,
});
function published(type: PolicyType, overrides: Record<string, unknown> = {}): PublishedPolicy {
  const parsed = parsePolicySnapshot({ documents: { [type]: entry(overrides) } })[type];
  if (parsed === undefined) throw new Error("fixture must parse");
  return parsed;
}
function visit(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}
afterEach(() => vi.mocked(publishedPolicy).mockReset());

describe("the committed snapshot (L-01)", () => {
  const raw = JSON.parse(
    readFileSync(resolve(process.cwd(), "src/data/policy-snapshot.json"), "utf8"),
  ) as { documents: Record<string, Record<string, unknown>> };

  it("only ever holds documents whose content matches their SHA-256 and never a draft placeholder", () => {
    for (const [type, document] of Object.entries(raw.documents)) {
      expect(POLICY_TYPES as readonly string[]).toContain(type);
      expect(sha(String(document["content"]))).toBe(document["contentSha256"]);
      expect(document["version"]).not.toBe("legacy-unversioned");
    }
  });

  it("is an empty default until the founder publishes and syncs a version", () => {
    expect(Object.keys(raw.documents)).toEqual([]);
  });
});

describe("parsing the snapshot defensively", () => {
  it("accepts a well-formed published document with its history", () => {
    const policy = published("TERMS");
    expect(policy).toMatchObject({
      documentType: "TERMS",
      version: "2026-11",
      history: [{ version: "2026-11" }, { version: "2026-10" }],
    });
  });

  it.each([
    ["an empty text", { content: "   " }],
    ["a missing hash", { contentSha256: "abc" }],
    ["the legacy placeholder", { version: "legacy-unversioned" }],
    ["a bad version label", { version: "has space" }],
    ["an invalid date", { effectiveAt: "tomorrow" }],
    ["an empty title", { title: "" }],
    ["a too long text", { content: "x".repeat(200_001) }],
  ])("ignores an entry with %s, leaving the DRAFT page", (_label, overrides) => {
    expect(parsePolicySnapshot({ documents: { TERMS: entry(overrides) } }).TERMS).toBeUndefined();
  });

  it("ignores unknown types and malformed snapshots, and drops bad history rows", () => {
    expect(parsePolicySnapshot(null)).toEqual({});
    expect(parsePolicySnapshot({ documents: { COOKIES: entry() } })).toEqual({});
    expect(
      published("TERMS", { history: [{ version: "legacy-unversioned" }, "x", { version: "ok" }] })
        .history,
    ).toEqual([]);
  });
});

describe("pages before anything is published", () => {
  it.each([
    ["/terms", /Understand what is available today/],
    ["/privacy", /Simple website. Clear data practices/],
    ["/risk-disclosure", /Know the limits of a simulation/],
    ["/refund", /Refund terms are not published yet/],
    ["/payout-terms", /Payout terms are not published yet/],
  ] as const)(
    "%s keeps its built-in text marked DRAFT — REQUIRES LEGAL REVIEW",
    (path, heading) => {
      visit(path);
      expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(heading);
      expect(screen.getByText(/DRAFT — REQUIRES LEGAL REVIEW/)).toBeInTheDocument();
    },
  );

  it("make no refund or payout promise", () => {
    visit("/refund");
    expect(screen.getByText(/makes no promise about refunds/)).toBeInTheDocument();
    visit("/payout-terms");
    expect(screen.getByText(/nothing on this page promises a payout/)).toBeInTheDocument();
  });
});

describe("pages after the founder publishes a version", () => {
  it.each([
    ["/terms", "TERMS"],
    ["/privacy", "PRIVACY"],
    ["/risk-disclosure", "RISK_DISCLOSURE"],
    ["/refund", "REFUND"],
    ["/payout-terms", "PAYOUT"],
  ] as const)("%s renders the published text with its version, date and hash", (path, type) => {
    vi.mocked(publishedPolicy).mockImplementation((requested) =>
      requested === type ? published(type, { title: `Published ${type}` }) : null,
    );
    visit(path);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(`Published ${type}`);
    expect(screen.queryByText(/DRAFT — REQUIRES LEGAL REVIEW/)).not.toBeInTheDocument();
    const text = screen.getByLabelText("Policy text");
    expect(text).toHaveTextContent("First paragraph.");
    expect(text.querySelectorAll("p")).toHaveLength(2);
    expect(text.querySelector("br")).not.toBeNull();
    const meta = within(screen.getByText("Content hash (SHA-256)").closest("dl")!);
    expect(meta.getByText("2026-11")).toBeInTheDocument();
    expect(meta.getByText(sha(content).slice(0, 16))).toBeInTheDocument();
    expect(meta.getByText("2026-11-15")).toBeInTheDocument();
  });

  it("shows the text as text, never as markup, and lists the version history", () => {
    vi.mocked(publishedPolicy).mockImplementation((type) =>
      type === "TERMS" ? published("TERMS") : null,
    );
    visit("/terms");
    const text = screen.getByLabelText("Policy text");
    expect(text).toHaveTextContent("Second paragraph <b>not markup</b>.");
    expect(text.querySelector("b")).toBeNull();
    const history = within(
      screen.getByRole("heading", { name: "Version history" }).closest("section")!,
    );
    expect(history.getByText(/Version 2026-11, effective/)).toHaveTextContent("(current)");
    expect(history.getByText(/Version 2026-10, effective/)).not.toHaveTextContent("(current)");
  });

  it("publishing one document does not unpublish the others", () => {
    vi.mocked(publishedPolicy).mockImplementation((type) =>
      type === "TERMS" ? published("TERMS") : null,
    );
    visit("/refund");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/not published yet/);
  });
});

describe("navigation and sitemap", () => {
  it("lists the refund and payout pages in the legal footer and the public pages", () => {
    visit("/");
    const footer = within(screen.getByRole("contentinfo"));
    expect(footer.getByRole("link", { name: "Refund policy" })).toHaveAttribute("href", "/refund");
    expect(footer.getByRole("link", { name: "Payout terms" })).toHaveAttribute(
      "href",
      "/payout-terms",
    );
    expect(publicPages.map((page) => page.path)).toEqual(
      expect.arrayContaining(["/refund", "/payout-terms"]),
    );
  });
});

describe("the founder-run sync script", () => {
  const view = (type: string, document: Record<string, unknown>, kind = "PUBLISHED") => ({
    documentType: type,
    display: { kind, draftBanner: null, document },
    history: [
      { version: "2026-11", effectiveAt: "2026-11-15T00:00:00.000Z", legacy: false },
      { version: "legacy-unversioned", effectiveAt: "2025-01-01T00:00:00.000Z", legacy: true },
    ],
    upcoming: null,
  });
  const document = (type: string, overrides: Record<string, unknown> = {}) => ({
    documentType: type,
    version: "2026-11",
    title: "Terms of Service",
    content,
    contentSha256: sha(content),
    publishedAt: "2026-10-30T09:00:00.000Z",
    effectiveAt: "2026-11-15T00:00:00.000Z",
    legacy: false,
    ...overrides,
  });

  it("copies only published documents, without the placeholder history", () => {
    const { snapshot, skipped } = snapshotFromViews(
      {
        TERMS: view("TERMS", document("TERMS")),
        PRIVACY: view("PRIVACY", document("PRIVACY", { content: "draft" }), "DRAFT"),
        RISK_DISCLOSURE: { display: { kind: "NONE", document: null }, history: [] },
      },
      "2026-11-01T00:00:00.000Z",
    );
    expect(Object.keys(snapshot.documents)).toEqual(["TERMS"]);
    expect(skipped).toEqual(["PRIVACY", "RISK_DISCLOSURE", "REFUND", "PAYOUT"]);
    expect(snapshot.documents["TERMS"]?.["history"]).toEqual([
      { version: "2026-11", effectiveAt: "2026-11-15T00:00:00.000Z" },
    ]);
    // What the script writes is exactly what the site accepts.
    expect(parsePolicySnapshot(snapshot).TERMS?.version).toBe("2026-11");
  });

  it("refuses to write when a document does not match its hash or has the wrong type", () => {
    expect(() =>
      snapshotFromViews(
        { TERMS: view("TERMS", document("TERMS", { contentSha256: "0".repeat(64) })) },
        "t",
      ),
    ).toThrow(/does not match its SHA-256/);
    expect(() => snapshotFromViews({ TERMS: view("TERMS", document("PRIVACY")) }, "t")).toThrow(
      /unexpected document/,
    );
    expect(() =>
      snapshotFromViews({ TERMS: view("TERMS", document("TERMS", { legacy: true })) }, "t"),
    ).toThrow(/unexpected document/);
  });
});
