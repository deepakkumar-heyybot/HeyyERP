// Text messages for sign-in codes (FR-ADM-06). Off unless the server names a way to send them:
// SMS_PROVIDER=http posts {to, text} to SMS_URL with a bearer SMS_TOKEN (the company's SMS service
// or a small relay in front of it); "console" only prints, and never in production.
declare global {
  // Tests put a function here to read what would have been sent.
  var __heyyerpTestSmsSink: ((message: { to: string; text: string }) => void) | undefined;
}

export const smsReady = () =>
  Boolean(process.env.NODE_ENV === "test" && globalThis.__heyyerpTestSmsSink) ||
  (process.env.SMS_PROVIDER === "console" && process.env.NODE_ENV !== "production") ||
  (process.env.SMS_PROVIDER === "http" && Boolean(process.env.SMS_URL && process.env.SMS_TOKEN));

export async function sendSms(to: string, text: string): Promise<void> {
  if (process.env.NODE_ENV === "test" && globalThis.__heyyerpTestSmsSink) {
    globalThis.__heyyerpTestSmsSink({ to, text });
    return;
  }
  if (process.env.SMS_PROVIDER === "console" && process.env.NODE_ENV !== "production") {
    console.info(`[sms, development only] to ${to}: ${text}`);
    return;
  }
  const answer = await fetch(process.env.SMS_URL!, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${process.env.SMS_TOKEN}` },
    body: JSON.stringify({ to, text }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!answer.ok) throw new Error(`the SMS service answered ${answer.status}`);
}

/** A phone number as +<country><number>; ten digits are taken as Indian. */
export function normalPhone(value: string): string | null {
  const bare = value.replace(/[\s()-]/g, "");
  if (/^[6-9]\d{9}$/.test(bare)) return `+91${bare}`;
  return /^\+\d{10,15}$/.test(bare) ? bare : null;
}
