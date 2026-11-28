import { createHash } from "node:crypto";

export type AuthEmailKind = "email_verify" | "password_reset";
export type AuthEmailDelivery = "sent" | "not_configured" | "failed";

/**
 * Server-side Resend adapter. It deliberately performs no send unless all
 * required configuration is present; tests can run without external side effects.
 */
export async function sendAuthEmail(input: {
  to: string;
  token: string;
  kind: AuthEmailKind;
  env?: Record<string, string | undefined>;
}): Promise<AuthEmailDelivery> {
  const env = input.env ?? process.env;
  if ((env.EMAIL_PROVIDER || "").toLowerCase() !== "resend" || !env.EMAIL_API_KEY || !env.EMAIL_FROM || !env.APP_BASE_URL) {
    return "not_configured";
  }

  const base = env.APP_BASE_URL.replace(/\/+$/, "");
  const path = input.kind === "email_verify" ? "/verify-email" : "/reset-password";
  const url = `${base}${path}?token=${encodeURIComponent(input.token)}`;
  const subject = input.kind === "email_verify" ? "Verify your AXYRON ATOMIC email" : "Reset your AXYRON ATOMIC password";
  const action = input.kind === "email_verify" ? "Verify email" : "Reset password";
  const text = `Use this one-time link to ${action.toLowerCase()}: ${url}\n\nIf you did not request this, you can ignore this message.`;
  const html = `<p>Use this one-time link to ${action.toLowerCase()}:</p><p><a href="${url}">${action}</a></p><p>If you did not request this, you can ignore this message.</p>`;

  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.EMAIL_API_KEY}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [input.to], subject, text, html }),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}


export type NotificationEmailInput = {
  id: string;
  to: string;
  title: string;
  message: string;
  href?: string | null;
};

/** Send account notifications to the verified account email (Gmail or another provider). */
export async function sendNotificationEmail(input: NotificationEmailInput): Promise<"sent" | "not_configured" | "failed"> {
  const env = process.env;
  if ((env.EMAIL_PROVIDER || "").toLowerCase() !== "resend" || !env.EMAIL_API_KEY || !env.EMAIL_FROM || !env.APP_BASE_URL) {
    return "not_configured";
  }
  const base = env.APP_BASE_URL.replace(/\\/+$/, "");
  const safeHref = input.href && input.href.startsWith("/") && !input.href.startsWith("//")
    ? base + input.href
    : base + "/app/account";
  const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char] || char);
  const subject = "[AXYRON ATOMIC] " + input.title;
  const text = input.title + "\n\n" + input.message + "\n\nAbrir cuenta: " + safeHref + "\n\nRecibes este mensaje porque es una notificación de seguridad o actividad de tu cuenta AXYRON ATOMIC.";
  const html = `<!doctype html><html lang="es"><body style="margin:0;background:#080d17;color:#e8eef7;font-family:Arial,sans-serif;padding:32px 16px"><main style="max-width:560px;margin:auto;background:#101a2a;border:1px solid #26374c;border-radius:12px;padding:28px"><p style="color:#78dff2;font-size:12px;letter-spacing:2px;font-weight:bold">AXYRON ATOMIC</p><h1 style="font-size:22px;line-height:1.3">${escapeHtml(input.title)}</h1><p style="font-size:15px;line-height:1.7;color:#c5d1e0">${escapeHtml(input.message)}</p><p style="margin:28px 0"><a href="${escapeHtml(safeHref)}" style="display:inline-block;background:#74dff1;color:#07111c;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:6px">Abrir mi cuenta</a></p><p style="font-size:12px;line-height:1.6;color:#8192a8">Recibes este mensaje porque es una notificación de seguridad o actividad de tu cuenta AXYRON ATOMIC.</p></main></body></html>`;
  const idempotencyKey = "axyron-notification-" + createHash("sha256").update(input.id).digest("hex");
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.EMAIL_API_KEY}`,
          "content-type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [input.to], subject, text, html }),
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) return "sent";
      if (response.status < 500 && response.status !== 429) return "failed";
    } catch {
      // Network errors and timeouts are retried with the same idempotency key.
    }
    if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 500 * (2 ** attempt)));
  }
  return "failed";
}
