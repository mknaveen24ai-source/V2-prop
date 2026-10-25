import { describe, expect, it } from "vitest";
import { renderAuthEmailTemplate } from "./templates.js";

const expiresAt = "2026-10-18T12:34:56.000Z";
const variants = [
  ["EMAIL_VERIFICATION", "Verify your Prop Venturas email", "Verify email", "/verify-email"],
  ["PASSWORD_RESET", "Reset your Prop Venturas password", "Reset password", "/reset-password"],
  [
    "ADMIN_INVITATION",
    "Accept your Prop Venturas Admin invitation",
    "Set up Admin access",
    "/invitation",
  ],
] as const;

describe("branded authentication email templates", () => {
  it.each(variants)("renders actionable HTML and text for %s", (kind, subject, action, path) => {
    const actionUrl = `https://app.example.test${path}#token=fixture%2Btoken%26value`;
    const rendered = renderAuthEmailTemplate({ kind, actionUrl, expiresAt });
    expect(rendered.subject).toBe(subject);
    expect(rendered.text).toContain(`${action}: ${actionUrl}`);
    expect(rendered.text).toContain(`This link expires at ${expiresAt}.`);
    expect(rendered.html).toContain(`<title>${subject}</title>`);
    expect(rendered.html).toContain(`>${action}</a>`);
    expect(rendered.html.split(`href="${actionUrl}"`)).toHaveLength(3);
    expect(rendered.html).toContain(`This link expires at ${expiresAt}.`);
    expect(rendered.html).toContain('lang="en"');
    expect(rendered.html).toContain('role="presentation"');
    expect(rendered.html).not.toMatch(/<(?:script|iframe|img|form)\b|https?:\/\/(?:fonts|cdn)\./i);
  });

  it("S-11: renders the existing-account notice with a sign-in link and no expiry", () => {
    const actionUrl = "https://app.example.test/login";
    const rendered = renderAuthEmailTemplate({ kind: "ACCOUNT_EXISTS", actionUrl, expiresAt });
    expect(rendered.subject).toBe("Someone tried to sign up with your Prop Venturas email");
    expect(rendered.text).toContain(`Sign in: ${actionUrl}`);
    expect(rendered.text).not.toContain("expires");
    expect(rendered.html).not.toContain("expires");
    expect(rendered.html.split(`href="${actionUrl}"`)).toHaveLength(3);
    expect(rendered.text).not.toMatch(/token/i);
  });

  it("escapes dynamic URL attributes, fallback text and expiry without changing plain text", () => {
    const actionUrl =
      "https://app.example.test/verify-email?next=\"<tag>'&mode=verify#token=fixture";
    const expiry = "2026-10-18T12:34:56Z <script>\"'&";
    const rendered = renderAuthEmailTemplate({
      kind: "EMAIL_VERIFICATION",
      actionUrl,
      expiresAt: expiry,
    });
    const escaped =
      "https://app.example.test/verify-email?next=&quot;&lt;tag&gt;&#39;&amp;mode=verify#token=fixture";
    expect(rendered.html.split(`href="${escaped}"`)).toHaveLength(3);
    expect(rendered.html).toContain(`>${escaped}</a>`);
    expect(rendered.html).toContain("2026-10-18T12:34:56Z &lt;script&gt;&quot;&#39;&amp;");
    expect(rendered.html).not.toContain("<script>");
    expect(rendered.html).not.toContain("<tag>");
    expect(rendered.text).toContain(actionUrl);
    expect(rendered.text).toContain(expiry);
  });

  it.each([
    "javascript:alert('fixture')",
    "data:text/html,fixture",
    "file:///fixture",
    "/verify-email#token=fixture",
  ])("rejects unsafe or relative action URLs without echoing them: %s", (actionUrl) => {
    expect(() => renderAuthEmailTemplate({ kind: "PASSWORD_RESET", actionUrl, expiresAt })).toThrow(
      /^AUTH_EMAIL_LINK_INVALID$/,
    );
  });

  it("supports the existing local HTTP origin and supplies mobile and Outlook layout fallbacks", () => {
    const actionUrl = "http://localhost:3000/reset-password#token=fixture";
    const rendered = renderAuthEmailTemplate({ kind: "PASSWORD_RESET", actionUrl, expiresAt });
    expect(rendered.text).toContain(actionUrl);
    expect(rendered.html).toContain(`href="${actionUrl}"`);
    expect(rendered.html).toContain("max-width:600px");
    expect(rendered.html).toContain("max-width: 600px");
    expect(rendered.html).toContain("word-break:break-all");
    expect(rendered.html).toContain("<!--[if mso]>");
    expect(rendered.html).toContain("background-color:#147f59");
  });

  it.each([
    ["EMAIL_VERIFICATION", "If you didn't create a Prop Venturas account"],
    ["PASSWORD_RESET", "Your password will stay the same."],
    ["ADMIN_INVITATION", "If you weren't expecting this invitation"],
  ] as const)("includes the correct unsolicited-request guidance for %s", (kind, guidance) => {
    const rendered = renderAuthEmailTemplate({
      kind,
      actionUrl: "https://app.example.test/#token=fixture",
      expiresAt,
    });
    expect(rendered.text).toContain(guidance);
  });
});
