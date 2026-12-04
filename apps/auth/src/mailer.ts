import { AsyncLocalStorage } from "node:async_hooks";
import nodemailer from "nodemailer";

const host = process.env.RESEND_SMTP_HOST ?? "smtp.resend.com";
const port = Number(process.env.RESEND_SMTP_PORT ?? 465);
const user = process.env.RESEND_SMTP_USER ?? "resend";
const password = process.env.RESEND_SMTP_PASSWORD;
const from = process.env.AUTH_EMAIL_FROM ?? "HeyyERP <deepak.kumar@heyybot.com>";

// Better Auth runs the mail function and only logs a failure, so a reset or verification request
// looks successful even when no e-mail left. A route that needs to know wraps its work in
// `traceMail`, which says whether a message was really sent and, if not, why.
type MailTrace = { sent: number; error?: string };
const traces = new AsyncLocalStorage<MailTrace>();

export async function traceMail<T>(work: () => Promise<T>): Promise<{ value: T; sent: boolean; error?: string }> {
  const trace: MailTrace = { sent: 0 };
  let value: T | undefined;
  try {
    value = await traces.run(trace, work);
  } catch (error) {
    // A send that throws here (our own invitation mail) is reported, not turned into a 500.
    trace.error ??= error instanceof Error ? error.message.slice(0, 200) : "The e-mail could not be sent";
  }
  return { value: value as T, sent: trace.sent > 0 && !trace.error, error: trace.error };
}

export const mailConfigured = () => Boolean(password);

export async function sendAuthEmail(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<void> {
  const trace = traces.getStore();
  try {
    await deliver(input);
    if (trace && !trace.error) trace.sent += 1;
  } catch (error) {
    const reason = error instanceof Error ? error.message.slice(0, 200) : "The e-mail could not be sent";
    console.error(`[mail] could not send "${input.subject}" to a ${input.to.split("@")[1] ?? "?"} address: ${reason}`);
    if (trace) trace.error = reason;
    throw error;
  }
}

async function deliver(input: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<void> {
  if (process.env.NODE_ENV === "test") {
    const hook = globalThis.__heyyerpTestMailSink;
    if (!hook) throw new Error("Test mail sink is not configured");
    hook(input);
    return;
  }
  if (!password) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("RESEND_SMTP_PASSWORD is required to send auth email");
    }
    // Local development without a mail service: show the email here so its link can be opened.
    const note = "No mail service is set up (RESEND_SMTP_PASSWORD), so nothing was sent";
    const trace = traces.getStore();
    if (trace) trace.error = note;
    console.warn(
      `\n[dev mail] RESEND_SMTP_PASSWORD is not set, so this email was NOT sent.\n` +
      `  To:      ${input.to}\n  Subject: ${input.subject}\n  ${input.text}\n`,
    );
    return;
  }
  const transport = nodemailer.createTransport({ host, port, secure: port === 465, auth: { user, pass: password } });
  try {
    await transport.sendMail({ from, ...input });
  } finally {
    transport.close();
  }
}
