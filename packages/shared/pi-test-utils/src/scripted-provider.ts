import { aborted } from "node:util";

import {
  fauxAssistantMessage,
  fauxProvider,
  getCurrentTools,
  type AssistantMessage,
  type FauxResponseFactory,
  type Message,
  type Tool,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";

import { assistantReply, type ScriptedReply } from "./provider-responses.ts";

export interface ProviderRequest {
  readonly messages: readonly Message[];
  readonly tools: readonly Tool[];
  readonly lastToolResult: ToolResultMessage | undefined;
}

export type ProviderStep =
  | ScriptedReply
  | ((request: ProviderRequest) => ScriptedReply | Promise<ScriptedReply>);

/**
 * A script belongs to one session. Steps are consumed in request order, including
 * follow-ups after a tool call. Slash commands may consume no steps at all.
 */
export function scriptedProvider(steps: readonly ProviderStep[]) {
  const requests: ProviderRequest[] = [];
  const faux = fauxProvider({ tokenSize: { min: 4, max: 4 } });
  let connected = false;
  let failure: { error: unknown; reported: boolean } | undefined;

  function responseFor(step: ProviderStep | undefined, index: number): FauxResponseFactory {
    return async (context, options) => {
      try {
        // Do not retain stream options: they can include credentials and callbacks.
        const messages = structuredClone(context.messages);
        const request = {
          messages,
          tools: getCurrentTools(messages),
          lastToolResult: messages.findLast((message) => message.role === "toolResult"),
        };
        requests.push(request);
        if (step === undefined) throw new Error(`Unexpected model request #${index + 1}`);
        const reply = typeof step === "function" ? step(request) : step;
        // Pi waits for the factory before checking cancellation. Release it even if
        // a test callback is still waiting for a deferred result.
        const result =
          options?.signal && reply instanceof Promise
            ? await Promise.race([reply, aborted(options.signal, request)])
            : await reply;
        return result === undefined ? fauxAssistantMessage([]) : assistantReply(result, index + 1);
      } catch (error) {
        // Pi turns factory throws into error messages. Preserve Vitest's original assertion and stack.
        failure ??= { error, reported: false };
        throw error;
      }
    };
  }

  faux.setResponses([...steps.map(responseFor), responseFor(undefined, steps.length)]);

  return {
    get requests(): readonly ProviderRequest[] {
      return requests;
    },
    connect() {
      if (connected) throw new Error("Create a new scripted provider for each Pi session");
      connected = true;
      return {
        provider: faux.provider,
        model: faux.getModel(),
        checkResponse(message: AssistantMessage) {
          if (failure) {
            failure.reported = true;
            throw failure.error;
          }
          if (
            message.stopReason === "error" &&
            !message.responseId?.startsWith("scripted-error-")
          ) {
            throw new Error(`Unexpected provider error: ${message.errorMessage}`);
          }
        },
        verify() {
          // Throwing twice would wrap the original assertion in a SuppressedError
          // when the caller uses await using.
          if (failure?.reported) return;
          if (failure) throw failure.error;
          const remaining = steps.length - requests.length;
          if (remaining > 0) throw new Error(`Unused provider steps: ${remaining}`);
        },
      };
    },
  };
}

export type ScriptedProvider = ReturnType<typeof scriptedProvider>;
