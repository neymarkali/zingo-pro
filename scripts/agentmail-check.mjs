/* Runs the AgentMail feature once: creates (or reuses) the agent inbox and
   sends one test message through it.
     npm run agentmail:check -- you@example.com
   The recipient is optional; without it the message goes to the inbox itself,
   which is the fastest way to see a reply arrive. The API key comes from the
   environment, or from the git-ignored .env.local when that file exists. */
import { AgentMailClient } from "agentmail";

try {
  process.loadEnvFile(".env.local");
} catch {
  // no .env.local: the key is expected from the real environment
}

const key = process.env.AGENTMAIL_API_KEY;
if (!key) {
  console.error("AGENTMAIL_API_KEY is not set (see .env.example).");
  process.exit(1);
}

const client = new AgentMailClient({ apiKey: key });
// Same clientId as the Worker: this returns the inbox the agent already uses.
const inbox = await client.inboxes.create({ clientId: "zingo-agent-v1", displayName: "ZINGO" });
console.log("inbox:", inbox.email, inbox.inboxId);

const to = process.argv[2] || inbox.email;
const sent = await client.inboxes.messages.send(inbox.inboxId, {
  to,
  subject: "ZINGO agent check",
  text: "AgentMail is connected. This message was sent by the ZINGO agent.",
});
console.log("sent:", sent.messageId, "to", to);
