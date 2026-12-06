import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import type { SubagentDefinition } from "./agents.ts";
import { isSubagentFinished, type SubagentManager } from "./manager.ts";
import type { SubagentThinking } from "./session.ts";
import {
  agentToolDescription,
  subagentFinishedText,
  subagentStatusLine,
  subagentToolResult,
  type AgentToolDetails,
} from "./tool-text.ts";
import { AgentCardBody, subagentTitle } from "./ui/agent-card.ts";

const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

const agentParameters = Type.Object({
  subagent_type: Type.Optional(
    Type.String({ description: "Agent type for a new agent. Required unless resume is set." }),
  ),
  name: Type.Optional(
    Type.String({
      description:
        "Unique task name for a new agent: lowercase words joined by hyphens, such as auth-review. Required unless resume is set. Names are never reused in a session.",
    }),
  ),
  prompt: Type.String({ description: "The task, or for resume the follow-up instruction." }),
  resume: Type.Optional(
    Type.String({
      description: "Task name of a finished agent to continue in its saved conversation.",
    }),
  ),
  run_in_background: Type.Optional(
    Type.Boolean({
      description: "false waits for the answer. Otherwise the result arrives later by itself.",
    }),
  ),
  model: Type.Optional(
    Type.String({
      description:
        "Model for this agent: provider/id, or a name such as \"opus 5.5\". Set it only when the user asks for a model. It replaces the agent type's own model. Leave it out to use the type's model, or yours when the type has none.",
    }),
  ),
  thinking: Type.Optional(StringEnum(thinkingLevels, { description: "Thinking level." })),
  max_turns: Type.Optional(
    Type.Integer({ minimum: 0, description: "Turn limit. 0 means unlimited." }),
  ),
  inherit_context: Type.Optional(
    Type.Boolean({ description: "Give the agent a copy of the conversation you currently see." }),
  ),
});

const nameParameter = Type.Object({
  name: Type.String({ description: "Task name returned by Agent." }),
});

/**
 * Gives the session's manager, or nothing before a session has started. The tools are registered
 * in the extension's default function, where no session exists yet.
 */
type SubagentManagerSource = () => SubagentManager | undefined;

function requireManager(getManager: SubagentManagerSource): SubagentManager {
  const manager = getManager();
  if (!manager) throw new Error("Agents are not available until the session has started.");
  return manager;
}

/**
 * Registers the `Agent` tool. Its description lists the agent types, which are known only after
 * the session starts, so it is registered again then. The later registration replaces this one.
 */
export function registerAgentTool(
  pi: ExtensionAPI,
  getManager: SubagentManagerSource,
  types: readonly SubagentDefinition[] | undefined,
): void {
  pi.registerTool({
    name: "Agent",
    label: "Agent",
    description: agentToolDescription(types),
    promptSnippet: "Delegate a task to a named agent that works in its own conversation",
    parameters: agentParameters,
    renderCall(args, theme) {
      const title = args.resume
        ? subagentTitle(theme, "resume", args.resume)
        : subagentTitle(theme, args.subagent_type, args.name);
      return new Text(title, 0, 0);
    },
    renderResult(result, options, theme, context) {
      const { id, run } = (result.details as AgentToolDetails | undefined) ?? {};
      const text = result.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
      if (context.isError || !id) {
        return new Text(theme.fg(context.isError ? "error" : "text", text), 0, 0);
      }
      const hint = context.keyHint("app.tools.expand", "to expand");
      // The agent is looked up on every draw. On /reload Pi redraws the chat before the session
      // has restored its agents, so the card shows the result text until they are back.
      return new AgentCardBody(
        () => getManager()?.runOutcome(id, run),
        theme,
        options.expanded,
        hint,
        text,
      );
    },
    async execute(_toolCallId, params, signal, onUpdate) {
      const manager = requireManager(getManager);
      // Checked before the launch changes the record.
      const continued = params.resume ? manager.find(params.resume) : undefined;
      const startedOver =
        continued && manager.continuesWithoutConversation(continued)
          ? `${continued.name} was interrupted before it started, so it has no earlier conversation. It began now with only this prompt.\n\n`
          : "";
      // StringEnum keeps the schema provider-friendly but types its value as unknown.
      const record = manager.launch({
        ...params,
        thinking: params.thinking as SubagentThinking | undefined,
      });
      const details = { id: record.id, run: record.run };
      if (record.background) {
        const where =
          record.status === "queued" ? "queued for the background" : "running in the background";
        return subagentToolResult(
          `${startedOver}Started ${record.name} (${record.agentType}) on ${record.model}, ${where}. Its result arrives by itself. Do not poll it or repeat its work. Continue with other work, or tell the user what you started and end your turn.`,
          details,
        );
      }
      // The manager notifies about every agent, so most notifications leave this text as it was.
      // Each update makes Pi draw the call again, so only a changed text is sent.
      let sentText: string | undefined;
      const update = () => {
        const text = `${record.name}: ${record.activity}`;
        if (text === sentText) return;
        sentText = text;
        onUpdate?.(subagentToolResult(text, details));
      };
      const unsubscribe = manager.subscribe(update);
      try {
        const outcome = await manager.waitForeground(record, signal);
        if (outcome === "background") {
          return subagentToolResult(
            `${record.name} moved to the background. Its result arrives by itself. Do not poll it or repeat its work.`,
            details,
          );
        }
        if (outcome === "aborted")
          return subagentToolResult(
            `Stopped ${record.name} because you were interrupted.`,
            details,
          );
        return subagentToolResult(startedOver + subagentFinishedText(record), details);
      } finally {
        unsubscribe();
      }
    },
  });
}

/** Registers the main session's tools: Agent, get_subagent_result, steer_subagent, stop_subagent. */
export function registerSubagentTools(pi: ExtensionAPI, getManager: SubagentManagerSource): void {
  registerAgentTool(pi, getManager, undefined);

  pi.registerTool({
    name: "get_subagent_result",
    label: "Agent result",
    description:
      "Read a finished agent's full result by task name and optional run number. For a running or queued run, report its status without waiting.",
    parameters: Type.Object({
      ...nameParameter.properties,
      run: Type.Optional(
        Type.Integer({ minimum: 1, description: "Run number. Omit for the latest run." }),
      ),
    }),
    async execute(_toolCallId, params) {
      const manager = requireManager(getManager);
      const agent = manager.find(params.name);
      if (!agent) throw new Error(`No agent named "${params.name}" exists in this session.`);
      const record = manager.runOutcome(agent.id, params.run);
      if (!record)
        throw new Error(`Agent "${params.name}" has no saved result for run ${params.run}.`);
      if (!isSubagentFinished(record.status)) {
        return subagentToolResult(
          `${subagentStatusLine(record)} Current activity: ${record.activity}.`,
          {
            id: record.id,
          },
        );
      }
      manager.consumeResult(record);
      return subagentToolResult(subagentFinishedText(record), { id: record.id, run: record.run });
    },
  });

  pi.registerTool({
    name: "steer_subagent",
    label: "Steer agent",
    description: "Send a correction to a running or queued agent by task name.",
    parameters: Type.Object({
      name: Type.String({ description: "Task name returned by Agent." }),
      message: Type.String({ description: "The correction for the agent." }),
    }),
    async execute(_toolCallId, params) {
      const record = await requireManager(getManager).steer(params.name, params.message);
      return subagentToolResult(`Sent the correction to ${record.name}.`, { id: record.id });
    },
  });

  pi.registerTool({
    name: "stop_subagent",
    label: "Stop agent",
    description:
      "Stop a running or queued agent by task name. Other agents keep running. No result is sent afterwards.",
    parameters: nameParameter,
    async execute(_toolCallId, params) {
      const record = await requireManager(getManager).stop(params.name, "model");
      return subagentToolResult(subagentStatusLine(record), { id: record.id });
    },
  });
}
