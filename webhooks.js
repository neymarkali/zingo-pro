// Outbound webhooks (Svix). Key ZINGO events are posted once to Svix, which signs
// them to the Standard Webhooks spec and handles delivery, retries and the
// delivery log for every endpoint registered on the application.
import { Svix } from "svix";

// Every event this app emits, with the description shown in the Svix portal.
export const WEBHOOK_EVENTS = {
  "pick.saved": "A player saved (or changed) a prediction for a match.",
  "round.settled": "A round was fully scored and its points were awarded.",
};

const APP_NAME = "ZINGO";
const DEFAULT_APP_ID = "zingo-pro";
const nowSec = () => Math.floor(Date.now() / 1000);

export const webhooksEnabled = (env) => Boolean(env && env.SVIX_API_KEY);
const appIdOf = (env) => String(env.SVIX_APP_ID || DEFAULT_APP_ID);

// The event types must exist before a message can use them. `upsert` is
// idempotent, so doing it once per isolate is enough and safe to repeat.
let prepared = null;
async function prepare(env, svix) {
  const app = appIdOf(env);
  if (prepared === app) return;
  for (const [name, description] of Object.entries(WEBHOOK_EVENTS)) {
    await svix.eventType.upsert(name, { description });
  }
  prepared = app;
}

// Sends one event to the application's endpoints. Resolves with the Svix message
// (or null when SVIX_API_KEY is not configured) and throws on an API error.
export async function sendWebhook(env, eventType, payload, { channels, eventId } = {}) {
  if (!webhooksEnabled(env)) return null;
  const svix = new Svix(String(env.SVIX_API_KEY));
  await prepare(env, svix);
  const appId = appIdOf(env);
  return svix.message.create(appId, {
    eventType,
    payload: { event: eventType, sent_at: nowSec(), ...payload },
    // Creates the Svix application on the very first message, then reuses it.
    application: { name: APP_NAME, uid: appId },
    ...(channels && channels.length ? { channels } : {}),
    ...(eventId ? { eventId } : {}),
  });
}

// A Svix outage must never break a player's request: the delivery rides on
// ctx.waitUntil() where there is one (so the API answers immediately), and the
// error is logged instead of thrown. Await it where the response does not matter.
export function emitWebhook(env, ctx, eventType, payload, opts) {
  if (!webhooksEnabled(env)) return null;
  const job = sendWebhook(env, eventType, payload, opts).catch((e) => {
    console.error("svix " + eventType + ": " + (e && e.message ? e.message : e));
    return null;
  });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(job);
  return job;
}
