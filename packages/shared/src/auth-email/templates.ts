export type AuthEmailKind =
  "EMAIL_VERIFICATION" | "PASSWORD_RESET" | "ADMIN_INVITATION" | "ACCOUNT_EXISTS";

interface AuthEmailTemplateInput {
  readonly kind: AuthEmailKind;
  readonly actionUrl: string;
  readonly expiresAt: string;
}

interface AuthEmailTemplate {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

const content = {
  EMAIL_VERIFICATION: {
    subject: "Verify your Prop Venturas email",
    heading: "Confirm your email address.",
    introduction: "Finish setting up your Prop Venturas account by confirming this email address.",
    action: "Verify email",
    security: "If you didn't create a Prop Venturas account, you can ignore this email.",
  },
  PASSWORD_RESET: {
    subject: "Reset your Prop Venturas password",
    heading: "Reset your password.",
    introduction: "We received a request to reset your Prop Venturas password.",
    action: "Reset password",
    security:
      "If you didn't request a password reset, ignore this email. Your password will stay the same.",
  },
  ADMIN_INVITATION: {
    subject: "Accept your Prop Venturas Admin invitation",
    heading: "Your Admin invitation.",
    introduction:
      "You've been invited to Prop Venturas Admin. Use the secure link below to set up your access.",
    action: "Set up Admin access",
    security: "If you weren't expecting this invitation, you can ignore this email.",
  },
  // S-11: registration with an existing email answers like a new sign-up and tells the owner.
  ACCOUNT_EXISTS: {
    subject: "Someone tried to sign up with your Prop Venturas email",
    heading: "You already have an account.",
    introduction:
      "Someone tried to create a new Prop Venturas account with this email address. No new account was created and your existing account is unchanged.",
    action: "Sign in",
    security:
      'If this was you, sign in or use "Forgot password" on the sign-in page. If it wasn\'t, you can ignore this email.',
  },
} as const satisfies Record<AuthEmailKind, object>;

/** Kinds whose link carries a one-time token that expires; ACCOUNT_EXISTS links to sign-in. */
const EXPIRING_LINK: Readonly<Record<AuthEmailKind, boolean>> = {
  EMAIL_VERIFICATION: true,
  PASSWORD_RESET: true,
  ADMIN_INVITATION: true,
  ACCOUNT_EXISTS: false,
};

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderAuthEmailTemplate(input: AuthEmailTemplateInput): AuthEmailTemplate {
  // Escaping an attribute alone does not make an executable URL scheme safe.
  // Never include a rejected token-bearing URL in the error.
  try {
    const url = new URL(input.actionUrl);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error();
  } catch {
    throw new Error("AUTH_EMAIL_LINK_INVALID");
  }

  const copy = content[input.kind];
  const actionUrl = escapeHtml(input.actionUrl);
  const expiry = EXPIRING_LINK[input.kind] ? `This link expires at ${input.expiresAt}.` : "";
  return {
    subject: copy.subject,
    text: [
      "Prop Venturas",
      copy.heading,
      copy.introduction,
      `${copy.action}: ${input.actionUrl}`,
      ...(expiry === "" ? [] : [expiry]),
      copy.security,
    ].join("\n\n"),
    // Tables and inline styles provide the baseline when clients strip CSS.
    // The conditional wrapper supplies Outlook's desktop width constraint.
    html: `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(copy.subject)}</title>
  <style>
    @media only screen and (max-width: 600px) {
      .email-outer { padding: 16px 12px !important; }
      .email-content { padding: 28px 20px !important; }
      .email-heading { font-size: 28px !important; }
      .email-action { width: 100% !important; }
      .email-action a { display: block !important; text-align: center !important; }
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f5f8f6;color:#111714;font-family:'Segoe UI',Helvetica,Arial,sans-serif;-webkit-text-size-adjust:100%;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(copy.introduction)}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:#f5f8f6;">
    <tr><td class="email-outer" align="center" style="padding:40px 16px;">
      <!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;table-layout:fixed;background-color:#ffffff;border:1px solid #dde5e1;border-radius:16px;">
        <tr><td class="email-content" style="padding:40px;">
          <p style="margin:0 0 36px;font-size:28px;line-height:32px;font-weight:900;letter-spacing:-1.5px;color:#111714;">PIP<span style="color:#00c853;">Z</span>ORA</p>
          <h1 class="email-heading" style="margin:0 0 16px;font-size:32px;line-height:1.2;font-weight:700;letter-spacing:-0.6px;color:#111714;">${escapeHtml(copy.heading)}</h1>
          <p style="margin:0 0 28px;font-size:16px;line-height:26px;color:#56635d;">${escapeHtml(copy.introduction)}</p>
          <table role="presentation" class="email-action" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px;">
            <tr><td align="center" bgcolor="#147f59" style="border-radius:8px;mso-padding-alt:15px 24px;">
              <a href="${actionUrl}" rel="noreferrer noopener" style="display:inline-block;padding:15px 24px;border:1px solid #147f59;border-radius:8px;font-size:16px;line-height:22px;font-weight:600;text-decoration:none;color:#ffffff;background-color:#147f59;">${escapeHtml(copy.action)}</a>
            </td></tr>
          </table>
          ${expiry === "" ? "" : `<p style="margin:0 0 28px;font-size:13px;line-height:21px;color:#56635d;">${escapeHtml(expiry)}</p>`}
          <p style="margin:0 0 8px;font-size:14px;line-height:23px;color:#56635d;">If the button doesn't work, copy and paste this link into your browser:</p>
          <p style="margin:0 0 28px;font-size:13px;line-height:21px;word-break:break-all;overflow-wrap:anywhere;word-wrap:break-word;">
            <a href="${actionUrl}" rel="noreferrer noopener" style="color:#147f59;text-decoration:underline;word-break:break-all;overflow-wrap:anywhere;word-wrap:break-word;">${actionUrl}</a>
          </p>
          <p style="margin:0;padding-top:24px;border-top:1px solid #dde5e1;font-size:13px;line-height:21px;color:#56635d;">${escapeHtml(copy.security)}</p>
        </td></tr>
      </table>
      <!--[if mso]></td></tr></table><![endif]-->
    </td></tr>
  </table>
</body>
</html>`,
  };
}
