// AgentMail: the ZINGO agent has its own email inbox. It is created once (the
// address is kept in z_meta), sends and replies through that inbox, and acts on
// the replies AgentMail delivers to the signed webhook. Every call needs
// AGENTMAIL_API_KEY (a Worker secret); without it nothing here runs and the API
// behaves exactly as before.
import { AgentMailClient } from "agentmail";
import { Webhook } from "svix";

const INBOX_KEY = "agentmail_inbox";
// clientId makes the create idempotent: a retry returns the same inbox.
const INBOX_CLIENT_ID = "zingo-agent-v1";
const LAST_KEY = "agentmail_last";
// One answer per thread, so two agents cannot answer each other forever.
const THREAD_PREFIX = "agentmail_thread:";
const EVENT_PREFIX = "agentmail_evt:";

const ACK_TEXT =
  "وصلتنا رسالتك في ZINGO، شكراً لك. سنرد عليك قريباً.\n\n" +
  "ZINGO received your message and will answer soon.";

export const agentmailEnabled = (env) => Boolean(env && env.AGENTMAIL_API_KEY);

const clientFor = (env) => new AgentMailClient({ apiKey: String(env.AGENTMAIL_API_KEY) });

// SDK errors quote the request; only the readable part is logged.
const reason = (e) => String((e && e.body && (e.body.message || e.body.detail)) || (e && e.message) || e);

async function readMeta(env, key) {
  const row = await env.DB.prepare("SELECT v FROM z_meta WHERE k=?").bind(key).first().catch(() => null);
  return row && row.v != null ? String(row.v) : "";
}
async function writeMeta(env, key, value) {
  await env.DB.prepare("INSERT INTO z_meta (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v")
    .bind(key, String(value)).run();
}

// The agent's inbox. Created on the first use, then read from z_meta so every
// isolate and every deploy sends from the same address.
export async function agentInbox(env) {
  if (!agentmailEnabled(env)) return null;
  const saved = await readMeta(env, INBOX_KEY);
  if (saved) {
    try {
      const row = JSON.parse(saved);
      if (row && row.inbox_id) return row;
    } catch (e) { /* not valid JSON: create the inbox again */ }
  }
  const inbox = await clientFor(env).inboxes.create({ clientId: INBOX_CLIENT_ID, displayName: "ZINGO" });
  const row = { inbox_id: inbox.inboxId, email: inbox.email };
  await writeMeta(env, INBOX_KEY, JSON.stringify(row));
  return row;
}

// Sends a new message through the agent's inbox, or replies to an existing one
// when replyToMessageId is given. Resolves with the send response.
export async function sendAgentMail(env, { to, subject, text, html, replyToMessageId } = {}) {
  if (!agentmailEnabled(env)) return null;
  const inbox = await agentInbox(env);
  const messages = clientFor(env).inboxes.messages;
  if (replyToMessageId) {
    return messages.reply(inbox.inbox_id, replyToMessageId, { text, ...(html ? { html } : {}) });
  }
  return messages.send(inbox.inbox_id, { to, subject: subject || "ZINGO", text, ...(html ? { html } : {}) });
}

// AgentMail signs every delivery with Svix (svix-id / svix-timestamp /
// svix-signature). The raw body is verified before anything is read from it:
// the signature is the only authentication on this route.
export async function handleAgentmailWebhook(request, env) {
  const secret = String(env.AGENTMAIL_WEBHOOK_SECRET || "");
  if (!secret) return { status: 503, body: { ok: false, error: "webhook_secret_unset" } };
  const payload = await request.text();
  try {
    new Webhook(secret).verify(payload, {
      "svix-id": request.headers.get("svix-id") || "",
      "svix-timestamp": request.headers.get("svix-timestamp") || "",
      "svix-signature": request.headers.get("svix-signature") || "",
    });
  } catch (e) {
    return { status: 400, body: { ok: false, error: "bad_signature" } };
  }
  const event = JSON.parse(payload);
  const eventType = String((event && event.event_type) || "");
  const eventId = String((event && event.event_id) || request.headers.get("svix-id") || "");
  if (eventType !== "message.received" || !event.message) {
    return { status: 200, body: { ok: true, ignored: eventType } };
  }
  const msg = event.message;
  // Delivery is at least once: event_id is the dedupe key.
  if (eventId && (await readMeta(env, EVENT_PREFIX + eventId))) {
    return { status: 200, body: { ok: true, duplicate: true } };
  }
  if (eventId) await writeMeta(env, EVENT_PREFIX + eventId, String(Math.floor(Date.now() / 1000)));
  const inbox = await agentInbox(env);
  const from = (msg.from_ || []).map((a) => String(a).toLowerCase());
  // Never answer the agent's own mail: that is how a loop starts.
  if (!inbox || (inbox.email && from.includes(String(inbox.email).toLowerCase()))) {
    return { status: 200, body: { ok: true, skipped: "own_message" } };
  }
  const threadId = String(msg.thread_id || msg.message_id || "");
  if (threadId && (await readMeta(env, THREAD_PREFIX + threadId))) {
    return { status: 200, body: { ok: true, skipped: "answered" } };
  }
  const text = String(msg.extracted_text || msg.text || "");
  await writeMeta(env, LAST_KEY, JSON.stringify({
    at: Math.floor(Date.now() / 1000),
    from,
    subject: String(msg.subject || ""),
    text: text.slice(0, 500),
  })).catch(() => {});
  try {
    const sent = await sendAgentMail(env, { replyToMessageId: String(msg.message_id || ""), text: ACK_TEXT });
    if (threadId) await writeMeta(env, THREAD_PREFIX + threadId, "1");
    return { status: 200, body: { ok: true, replied: true, id: sent && sent.messageId } };
  } catch (e) {
    // Answering later would spam the sender, so the error is logged, not retried.
    console.error("agentmail reply: " + reason(e));
    return { status: 200, body: { ok: true, replied: false, error: reason(e) } };
  }
}
