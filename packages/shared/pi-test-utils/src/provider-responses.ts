import {
  fauxAssistantMessage,
  fauxToolCall,
  type AssistantMessage,
  type ToolCall,
} from "@earendil-works/pi-ai";

export function toolCall(name: string, args: ToolCall["arguments"]) {
  return { type: "toolCall", name, args } as const;
}

export function providerError(message: string) {
  return { type: "error", message } as const;
}

export type ScriptedReply = string | ReturnType<typeof toolCall> | ReturnType<typeof providerError>;

export function assistantReply(reply: ScriptedReply, requestNumber: number): AssistantMessage {
  if (typeof reply === "string") return fauxAssistantMessage(reply);
  if (reply.type === "error") {
    return fauxAssistantMessage([], {
      stopReason: "error",
      errorMessage: reply.message,
      responseId: `scripted-error-${requestNumber}`,
    });
  }
  const call = fauxToolCall(reply.name, reply.args, { id: `call-${requestNumber}` });
  return fauxAssistantMessage(call, { stopReason: "toolUse" });
}
