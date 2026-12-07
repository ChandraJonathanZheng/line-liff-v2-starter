// LINE rejected the ID token (expired, or issued for another channel). The client can fix it by logging in again.
export class LineAuthError extends Error {
  constructor(message, reason) { super(message); this.reason = reason; }
}

export async function getLineIdentity(request) {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (process.env.DEV_MODE === "true" && token === "dev-mode-token") {
    return { sub: "dev-user", name: "Dev User", picture: null };
  }
  const clientId = process.env.LINE_CHANNEL_ID || process.env.LIFF_ID?.split("-")[0];
  if (!clientId) throw new Error("Server is missing LINE_CHANNEL_ID.");
  if (!token) throw new LineAuthError("Open this app from LINE again and sign in.", "missing_token");

  const response = await fetch("https://api.line.me/oauth2/v2.1/verify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ id_token: token, client_id: clientId }),
  });
  if (!response.ok) {
    const details = await response.json().catch(() => ({}));
    const reason = details.error_description || details.error || `HTTP ${response.status}`;
    console.warn(`LINE ID token verification failed (client_id ${clientId}): ${reason}`);
    throw new LineAuthError(`Your LINE session could not be verified (${reason}).`, reason);
  }

  const identity = await response.json();
  if (!identity.sub) throw new Error("LINE account identifier is missing.");
  return identity;
}
