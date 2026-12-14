import type { PluginServerContext } from "@getpaseo/plugin/server";
import { onHookEvent } from "./hooks";

/**
 * This fork: how the Assistant runs without Bypass. It is created in Claude's
 * "default" mode (Always Ask): shell commands, file edits, web fetches and
 * every other MCP tool ask the person first. Only the board's own tools are
 * pre-approved, by name on Paseo's MCP server (`allowedTools`), and as a
 * fallback a permission request for one of them from the Assistant is
 * answered "allow" here. None of these tools sends anything to people: the
 * outbox (`server/assistant-outbox.ts`) waits for the person's Send.
 */

export const ASSISTANT_MODE = "default";
/** Paseo serves plugin tools on the agent's own MCP server under this name. */
export const PASEO_MCP_SERVER = "paseo";

/** Every tool the Assistant gets (`server/overseer-tools.ts`, `server/assistant-tools.ts`, `board_needs_you`). */
export const ASSISTANT_TOOL_NAMES = [
  "board_digest",
  "board_send_to_agent",
  "board_start_agent",
  "board_schedule_check_back",
  "board_list_todos",
  "board_team_status",
  "board_needs_you",
  "board_slack_send",
  "board_slack_search",
  "board_slack_read",
  "board_calendar_today",
  "board_calendar_draft_event",
  "board_todo_add",
  "board_todo_done",
  "board_outbox",
  // This fork: its memory (`server/assistant-memory.ts`); written silently, so never a prompt.
  "board_memory",
  // Standing work (`server/specialists.ts`, `server/skills.ts`): hand jobs to specialists, propose and read skills.
  "board_specialists",
  "board_hand_to_specialist",
  "board_learn",
  "board_skill",
  // The artifact bank (`server/artifacts.ts`): search, and add what someone sent.
  "board_artifacts_search",
  "board_artifact_add",
] as const;

/** Claude's `allowedTools` entries for them. */
export function assistantAllowedTools(): string[] {
  return ASSISTANT_TOOL_NAMES.map((name) => `mcp__${PASEO_MCP_SERVER}__${name}`);
}

/** Whether a permission request names one of the Assistant's own board tools. */
export function isAssistantTool(name: string): boolean {
  const bare = name.startsWith(`mcp__${PASEO_MCP_SERVER}__`) ? name.slice(`mcp__${PASEO_MCP_SERVER}__`.length) : name;
  return (ASSISTANT_TOOL_NAMES as readonly string[]).includes(bare);
}

/** Answers "allow" to the Assistant's requests for its board tools; every other request stays with the person. */
export function registerAssistantPermissions(server: Parameters<typeof onHookEvent>[0], isAssistant: (agentId: string) => Promise<boolean>): () => void {
  return onHookEvent(server as Pick<PluginServerContext, "on" | "before" | "addHook">, "agent.permission.before", async ({ agent, request }, context) => {
    if (request.kind !== "tool" || !isAssistantTool(request.name)) return;
    if (!context?.paseo || !(await isAssistant(agent.id))) return;
    await context.paseo.agents.ref(agent.id).respondToPermission({ requestId: request.id, response: { behavior: "allow" } }).catch(() => undefined);
  });
}
