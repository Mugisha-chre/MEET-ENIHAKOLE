/**
 * Transactional auth emails (verification code, welcome, welcome back).
 * Table-based, inline-styled layout so it renders correctly in Gmail, Outlook and Apple Mail, and collapses
 * cleanly on phones (fluid 100% width card, large tappable code, no fixed pixel widths on small screens).
 */
import { EMAIL_LOGO_BASE64, EMAIL_LOGO_CID } from "./emailLogo.js";

const BRAND = "#8f2141";
const BRAND_DARK = "#5e1f35";
const INK = "#3b2630";
const MUTED = "#7f6c74";
const PAGE_BG = "#f6ede9";
const CARD_BG = "#fffdfa";
const SOFT = "#f8eff0";
const LINE = "#ead9dc";

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] as string));
}

export function appBaseUrl(): string {
  for (const candidate of [process.env.FRONTEND_APP_URL, process.env.APP_URL]) {
    const value = candidate?.trim();
    if (value && /^https?:\/\//i.test(value)) return value.replace(/\/$/, "");
  }
  return "";
}

function shell(opts: { preheader: string; title: string; bodyHtml: string }): string {
  const logo = `<img src="cid:${EMAIL_LOGO_CID}" width="52" height="52" alt="MEET ENIHAKOLE" style="display:block;margin:0 auto 14px;border:0;border-radius:14px;width:52px;height:52px;"/>`;
  return `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="color-scheme" content="light only"/><meta name="supported-color-schemes" content="light only"/>
<title>${esc(opts.title)}</title>
<style>
  @media only screen and (max-width:480px){
    .wrap{padding:14px 10px !important}
    .card-pad{padding:26px 18px !important}
    .code{font-size:26px !important;letter-spacing:4px !important;padding:14px 6px !important}
    h1.t{font-size:17px !important}
    .btn a{display:block !important;padding:13px 10px !important;font-size:13px !important}
  }
</style></head>
<body style="margin:0;padding:0;background:${PAGE_BG};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(opts.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAGE_BG};">
<tr><td align="center" class="wrap" style="padding:32px 16px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;">
    <tr><td style="height:6px;background:linear-gradient(90deg,${BRAND_DARK},${BRAND});border-radius:16px 16px 0 0;font-size:0;line-height:0;">&nbsp;</td></tr>
    <tr><td class="card-pad" style="background:${CARD_BG};border:1px solid ${LINE};border-top:0;border-radius:0 0 16px 16px;padding:34px 32px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:${INK};">
      <div style="text-align:center;">${logo}<div style="font-size:11px;font-weight:700;letter-spacing:.12em;color:${BRAND};text-transform:uppercase;white-space:nowrap;">MEET ENIHAKOLE</div></div>
      ${opts.bodyHtml}
    </td></tr>
    <tr><td style="padding:18px 8px 0;text-align:center;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:${MUTED};">
      You are receiving this email because it was used on MEET ENIHAKOLE.<br/>Prayer and fellowship meetings, together.
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

const h1 = (text: string) => `<h1 class="t" style="margin:18px 0 10px;text-align:center;font-size:21px;line-height:1.3;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:${INK};">${text}</h1>`;
const p = (text: string, extra = "") => `<p style="margin:0 0 14px;font-size:15px;line-height:1.65;color:${INK};${extra}">${text}</p>`;
const button = (href: string, label: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" class="btn" style="padding:6px 0 4px;"><a href="${esc(href)}" style="display:inline-block;padding:13px 24px;border-radius:12px;background:${BRAND};color:#ffffff;font-size:14px;font-weight:700;text-decoration:none;white-space:nowrap;">${esc(label)}</a></td></tr></table>`;

export function verificationEmail(input: { firstName: string; code: string; existingAccount: boolean }): { subject: string; html: string; text: string } {
  const name = esc(input.firstName || "there");
  const codeBlock = `<div class="code" style="margin:20px 0;padding:18px 10px;background:${SOFT};border:1px solid ${LINE};border-radius:14px;text-align:center;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:30px;font-weight:800;letter-spacing:8px;color:${BRAND_DARK};white-space:nowrap;overflow:hidden;">${esc(input.code)}</div>`;
  const body = input.existingAccount
    ? `${h1(`Welcome back, ${name}`)}${p("Use this code to sign in to your account:", "text-align:center;")}${codeBlock}`
    : `${h1("Welcome to MEET ENIHAKOLE")}${p(name === "there" ? "Hello," : `Hello ${name},`)}${p("Use this code to verify your email and finish creating your account:")}${codeBlock}`;
  const tail = p("This code expires in 10 minutes. If you did not request it, you can safely ignore this email.", `font-size:13px;color:${MUTED};text-align:center;`);
  return {
    subject: input.existingAccount ? "Your MEET ENIHAKOLE sign-in code" : "Your MEET ENIHAKOLE verification code",
    html: shell({ preheader: `Your code is ${input.code}. It expires in 10 minutes.`, title: "Your verification code", bodyHtml: body + tail }),
    text: `Your MEET ENIHAKOLE code is ${input.code}. It expires in 10 minutes. If you did not request it, ignore this email.`,
  };
}

export function welcomeEmail(input: { firstName: string }): { subject: string; html: string; text: string } {
  const base = appBaseUrl();
  const name = esc(input.firstName || "friend");
  const body = `${h1(`Welcome, ${name}`)}${p("Your account is ready. You can now join prayer and fellowship meetings, schedule your own gatherings and keep every recording and note in one place.", "text-align:center;")}${base ? button(base, "Open MEET ENIHAKOLE") : ""}${p("You will stay signed in on this device until you choose to log out.", `font-size:13px;color:${MUTED};text-align:center;margin-top:16px;`)}`;
  return {
    subject: "Welcome to MEET ENIHAKOLE",
    html: shell({ preheader: "Your account is ready.", title: "Welcome to MEET ENIHAKOLE", bodyHtml: body }),
    text: `Welcome to MEET ENIHAKOLE, ${input.firstName}! Your account is ready.${base ? ` Open the app: ${base}` : ""}`,
  };
}

export function welcomeBackEmail(input: { firstName: string }): { subject: string; html: string; text: string } {
  const base = appBaseUrl();
  const name = esc(input.firstName || "friend");
  const when = new Date().toUTCString().replace(" GMT", " UTC");
  const body = `${h1(`Welcome back, ${name}`)}${p("You just signed in to MEET ENIHAKOLE. It is good to see you again.", "text-align:center;")}${base ? button(base, "Open MEET ENIHAKOLE") : ""}${p(`Signed in on ${esc(when)}. If this was not you, contact the platform administrator.`, `font-size:13px;color:${MUTED};text-align:center;margin-top:16px;`)}`;
  return {
    subject: "Welcome back to MEET ENIHAKOLE",
    html: shell({ preheader: "You just signed in.", title: "Welcome back", bodyHtml: body }),
    text: `Welcome back to MEET ENIHAKOLE, ${input.firstName}. You just signed in. If this was not you, contact the platform administrator.`,
  };
}

export async function sendEmail(to: string, message: { subject: string; html: string; text: string }): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim();
  if (!apiKey || !from) throw new Error("Email sign-in is not configured. Add RESEND_API_KEY and EMAIL_FROM to the backend environment.");
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject: message.subject, html: message.html, text: message.text, attachments: message.html.includes(`cid:${EMAIL_LOGO_CID}`) ? [{ filename: "logo.png", content: EMAIL_LOGO_BASE64, content_type: "image/png", content_id: EMAIL_LOGO_CID }] : undefined }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(data.message || "The email could not be delivered.");
  }
}
