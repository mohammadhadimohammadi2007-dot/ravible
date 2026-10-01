import { env, isDev } from "@/lib/env";

type Mail = { to: string; subject: string; text: string; html?: string };

/**
 * Send one transactional email. In dev with no SMTP configured, dumps the
 * message to the console so the verification link can be followed without
 * setting up a real mailer. In prod, SMTP config is required — if it isn't
 * there we now shout about it rather than silently swallowing the send.
 *
 * We used to import nodemailer via `new Function("s","return import(s)")`
 * to defeat bundler tracing when nodemailer wasn't installed. It is a hard
 * dependency now (see package.json), so an ordinary import is cleaner and
 * makes Next's build correctly copy it into any traced/standalone output.
 */
export async function sendMail(mail: Mail): Promise<void> {
  if (!env.SMTP_HOST) {
    if (isDev) {
      console.log(
        `\n\n📧 ─── EMAIL (dev, not sent) ───\nTo: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n────────────────────────────────\n`,
      );
      return;
    }
    console.error(
      "[mailer] SMTP_HOST is not set in production — the mail was NOT sent. " +
        "Configure SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS / SMTP_FROM.",
    );
    return;
  }

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const nodemailer = (await import("nodemailer")).default;

  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    // 465 is SMTPS (implicit TLS); 587 is submission with STARTTLS.
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER && env.SMTP_PASS ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    // Gmail-from-Iran adds enough latency that the default 10s connect can
    // false-negative on the first try after a container restart. 25s covers
    // the tail without letting a real outage hang a request.
    connectionTimeout: 25_000,
    greetingTimeout: 25_000,
    socketTimeout: 25_000,
  });

  try {
    const info = await transporter.sendMail({
      from: env.SMTP_FROM,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });
    if (isDev) console.log(`[mailer] sent ${info.messageId} → ${mail.to}`);
  } catch (err) {
    // A failure here is worth logging loudly — silently dropping mail was
    // the actual bug this file is redesigning around.
    console.error(`[mailer] send failed to ${mail.to}:`, err);
    throw err;
  }
}

/* ─── Branded HTML shell ──────────────────────────────────────────────
   Email is not the web: no flexbox, no grid, no external CSS, and half the
   clients strip <style>. So this is table-based with everything inlined, one
   centred card, and a "bulletproof" (table-wrapped) button that survives
   Outlook. Colours are the app's — iris accent on a light card — kept light
   rather than dark because a dark email renders unpredictably across clients
   while the brand still reads through the accent. */

const ACCENT = "#6544E8";
const ACCENT_DARK = "#4d31c7";
const INK = "#1b1830";
const MUTED = "#6b6880";
const BORDER = "#e9e6f5";
const BG = "#f4f2fb";
const CARD = "#ffffff";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function shell(opts: {
  preheader: string;
  heading: string;
  intro: string;
  buttonLabel: string;
  url: string;
  footnote: string;
  security: string;
}): string {
  const url = escapeHtml(opts.url);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(opts.heading)}</title>
</head>
<body style="margin:0;padding:0;background:${BG};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;">
<!-- Preheader: the grey preview line in the inbox, hidden in the body. -->
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BG};">${escapeHtml(opts.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG};">
  <tr>
    <td align="center" style="padding:36px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:${CARD};border:1px solid ${BORDER};border-radius:18px;overflow:hidden;">
        <!-- Header / wordmark -->
        <tr>
          <td style="padding:28px 32px 4px 32px;">
            <table role="presentation" cellpadding="0" cellspacing="0">
              <tr>
                <td style="width:32px;height:32px;background:${ACCENT};border-radius:9px;text-align:center;vertical-align:middle;">
                  <span style="color:#ffffff;font-size:15px;font-weight:700;font-family:Georgia,'Times New Roman',serif;line-height:32px;">T</span>
                </td>
                <td style="padding-left:11px;font-family:Georgia,'Times New Roman',serif;font-size:19px;font-weight:700;color:${INK};letter-spacing:-0.2px;">Ravible</td>
              </tr>
            </table>
          </td>
        </tr>
        <!-- Body -->
        <tr>
          <td style="padding:22px 32px 6px 32px;">
            <h1 style="margin:0 0 12px 0;font-size:23px;line-height:1.28;color:${INK};font-weight:700;letter-spacing:-0.3px;">${escapeHtml(opts.heading)}</h1>
            <p style="margin:0;font-size:14.5px;line-height:1.6;color:${MUTED};">${escapeHtml(opts.intro)}</p>
          </td>
        </tr>
        <!-- Bulletproof button -->
        <tr>
          <td style="padding:24px 32px 6px 32px;">
            <table role="presentation" cellpadding="0" cellspacing="0">
              <tr>
                <td align="center" bgcolor="${ACCENT}" style="border-radius:11px;box-shadow:0 1px 0 ${ACCENT_DARK};">
                  <a href="${url}" target="_blank" style="display:inline-block;padding:13px 28px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:14.5px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:11px;letter-spacing:0.1px;">${escapeHtml(opts.buttonLabel)} &rarr;</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <!-- Fallback link -->
        <tr>
          <td style="padding:14px 32px 4px 32px;">
            <p style="margin:0;font-size:12px;line-height:1.55;color:${MUTED};">Button not working? Paste this into your browser:</p>
            <p style="margin:5px 0 0 0;font-size:12px;line-height:1.55;word-break:break-all;"><a href="${url}" target="_blank" style="color:${ACCENT};text-decoration:none;">${url}</a></p>
          </td>
        </tr>
        <!-- Security note -->
        <tr>
          <td style="padding:22px 32px 8px 32px;">
            <div style="border-top:1px solid ${BORDER};padding-top:16px;">
              <p style="margin:0;font-size:12px;line-height:1.6;color:${MUTED};">${escapeHtml(opts.security)}</p>
            </div>
          </td>
        </tr>
        <!-- Footnote -->
        <tr>
          <td style="padding:6px 32px 26px 32px;">
            <p style="margin:0;font-size:11.5px;line-height:1.55;color:${MUTED};">${escapeHtml(opts.footnote)}</p>
          </td>
        </tr>
      </table>
      <p style="max-width:480px;margin:18px auto 0 auto;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;font-size:11px;color:${MUTED};text-align:center;letter-spacing:0.15px;">Ravible &middot; Same room. Same song. Same second.</p>
    </td>
  </tr>
</table>
</body>
</html>`;
}

export function verifyEmailBody(link: string): { text: string; html: string } {
  return {
    text: `Welcome to Ravible.

Confirm your email so your friends can find you and your account is fully activated:

${link}

This link is single-use and expires in 24 hours.

If you didn't sign up for Ravible, someone typed your address by mistake — you can safely ignore this email.

— The Ravible team`,
    html: shell({
      preheader: "Confirm your email to finish setting up your Ravible account.",
      heading: "Confirm your email",
      intro:
        "Welcome to Ravible. Tap the button below to confirm your address and finish setting up your account.",
      buttonLabel: "Confirm email",
      url: link,
      security:
        "This link is single-use and expires in 24 hours. If you didn't sign up for Ravible, you can safely ignore this email — the account isn't active until this step is done.",
      footnote:
        "Sent to activate your Ravible account. This is a transactional email, so it isn't part of any mailing list.",
    }),
  };
}

export function resetPasswordBody(link: string): { text: string; html: string } {
  return {
    text: `A password reset was requested for your Ravible account.

Set a new password by opening this link:

${link}

This link is single-use and expires in 30 minutes.

If you didn't request a reset, someone typed your address by mistake — you don't have to do anything, and your current password still works.

— The Ravible team`,
    html: shell({
      preheader: "Reset your Ravible password.",
      heading: "Reset your password",
      intro:
        "We got a request to reset the password for your Ravible account. Tap below to choose a new one.",
      buttonLabel: "Reset password",
      url: link,
      security:
        "This link is single-use and expires in 30 minutes. If you didn't ask for a reset, you can ignore this — your password won't change until you open the link and set a new one.",
      footnote:
        "Sent because someone entered this address on the Ravible password-reset page. This is a transactional email.",
    }),
  };
}
