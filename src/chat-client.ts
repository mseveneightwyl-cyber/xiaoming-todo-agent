import type { ChatMessage, ChatReply, TaskSelection } from "../shared/chat.ts";

function isTaskSelection(value: unknown): value is TaskSelection {
  if (typeof value !== "object" || value === null || !("refs" in value)) return false;
  return (
    Array.isArray(value.refs) &&
    value.refs.length > 0 &&
    value.refs.every((ref) => typeof ref === "string" && /^[a-f0-9]{24}$/u.test(ref)) &&
    (!("action" in value) ||
      value.action === "complete" ||
      value.action === "delete" ||
      value.action === "reopen") &&
    (!("titles" in value) ||
      (Array.isArray(value.titles) &&
        value.titles.length === value.refs.length &&
        value.titles.every((title) => typeof title === "string"))) &&
    (!("source" in value) || value.source === "created" || value.source === "cancelled") &&
    (!("condition" in value) || value.condition === "pending" || value.condition === "done") &&
    (!("confirmAll" in value) || value.confirmAll === true)
  );
}

export async function requestReply(messages: ChatMessage[]): Promise<ChatReply> {
  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  const body: unknown = await response.json();
  if (typeof body === "object" && body !== null) {
    if (response.ok && "reply" in body && typeof body.reply === "string") {
      const { reply } = body;
      if ("selection" in body && isTaskSelection(body.selection)) {
        return { reply, selection: body.selection };
      }
      return { reply };
    }
    if ("error" in body && typeof body.error === "string") throw new Error(body.error);
  }
  throw new Error("服务暂时不可用。");
}
