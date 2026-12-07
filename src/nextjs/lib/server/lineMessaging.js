// Sends push messages from the LINE Official Account (Messaging API).
// Never throws: a failed message must not undo or block the action that triggered it.
const PUSH_URL = "https://api.line.me/v2/bot/message/push";
const LINE_USER_ID = /^U[0-9a-f]{32}$/i;

export async function pushMessage(to, messages) {
  const token = process.env.LINE_MESSAGING_TOKEN;
  if (!token) return { status: "skipped", error: "LINE_MESSAGING_TOKEN is not set." };
  // DEV_MODE users ("dev-user") are not real LINE accounts.
  if (!LINE_USER_ID.test(String(to))) return { status: "skipped", error: "Not a LINE user ID." };

  try {
    const response = await fetch(PUSH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ to, messages }),
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) return { status: "sent", error: null };
    // 400 usually means the user has not added or has blocked the Official Account; 429 means the monthly quota is used up.
    const details = await response.json().catch(() => ({}));
    const error = `HTTP ${response.status}: ${details.message || "push failed"}`;
    console.warn(`LINE push failed: ${error}`);
    return { status: "failed", error };
  } catch (error) {
    console.warn("LINE push failed", error);
    return { status: "failed", error: error.message || "push failed" };
  }
}
