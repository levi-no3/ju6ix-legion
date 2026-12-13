import type { Session } from "../session/session.js";
import type { LlmMessage } from "../llm/types.js";

function messageText(message: LlmMessage): string {
  const parts: string[] = [];
  for (const block of message.content) {
    if (block.type === "text") parts.push(block.text);
  }
  return parts.join("\n");
}

/** Render one session as a human-readable Markdown transcript. */
export function sessionToMarkdown(session: Session): string {
  const lines: string[] = [
    `# ${session.header.title ?? session.header.id}`,
    "",
    `- Session: \`${session.header.id}\``,
    `- Created: ${new Date(session.header.createdAt).toISOString()}`,
  ];
  if (session.header.cwd) lines.push(`- Working directory: \`${session.header.cwd}\``);
  lines.push(`- Events: ${session.log.all().length}`);

  for (const message of session.messages()) {
    lines.push("", `## ${message.role}`, "");
    const text = messageText(message);
    if (text) lines.push(text);
    for (const block of message.content) {
      if (block.type === "reasoning") lines.push(`> reasoning: ${block.text}`);
      if (block.type === "tool-call") lines.push(`- tool call \`${block.name}\` (${block.id})`);
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/** Render the raw session event log as JSON Lines, one event per line. */
export function sessionToJsonl(session: Session): string {
  const events = session.log.all();
  if (events.length === 0) return "";
  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

/** Render the complete session snapshot as pretty-printed JSON. */
export function sessionToJson(session: Session): string {
  return JSON.stringify(
    { header: session.header, events: session.log.all() },
    null,
    2,
  );
}
