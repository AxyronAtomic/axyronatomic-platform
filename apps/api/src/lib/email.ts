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
