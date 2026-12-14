import type { AgentToolContext, AgentToolDefinition, PluginHookContext, PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import { z } from "zod";
import { CHECKBACK_MESSAGE_MAX } from "../shared/checkbacks-rpc";
import { OVERSEER_LABEL } from "../shared/overseer-rpc";
import { TITLE_HELPER_LABEL } from "../shared/title-generation";
import { scheduleCheckbackTool, type CheckbackStore, type PaseoKeeper } from "./checkbacks";
import { SPECIALIST_LABEL } from "../shared/standing-rpc";

/**
 * This fork: the board's agent tools, attached when a session opens (Paseo
 * 0.15+ serves them on the agent's own Paseo MCP; the daemon names the caller).
 * Names start with `board_`: plugin tools share Paseo's namespace, and a
 * clash takes down the agent's whole Paseo tool list.
 *
 * - Every interactive, non-background top-level agent gets
 *   `board_check_back_later`.
 * - The Overseer (`server/overseer.ts`) gets its own set instead.
 *
 * Other modules may add their own tools with hooks of their own; each one
 * appends to `request.tools`.
 */

const PARENT_LABEL = "paseo.parent-agent-id";

export const checkBackLaterInput = z.object({
  message: z.string().trim().min(1).max(CHECKBACK_MESSAGE_MAX).describe("What you want to read when you are woken up: what to check and what to do next."),
  at: z.string().trim().max(64).optional().describe("When, as an ISO 8601 time with its offset."),
  after_minutes: z.number().min(1).max(43_200).optional().describe("Or: in this many minutes."),
});

/** `board_check_back_later`: an agent schedules a message to itself. */
export function checkBackLaterTool(store: CheckbackStore): AgentToolDefinition {
  return {
    name: "board_check_back_later",
    description: "Schedule a message to yourself for later (to check on a build, a deploy, a reply...): give `at` (ISO time) or `after_minutes`. It arrives once you are not running. Returns a receipt.",
    input: checkBackLaterInput,
    async execute(input: unknown, context: AgentToolContext) {
      try {
        const args = checkBackLaterInput.parse(input ?? {});
        return await scheduleCheckbackTool(store, { ...args, agentId: context.agent.id, by: "agent" });
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}

export type ToolSetKind = "agent" | "overseer" | "specialist";

/** Which set this session gets: none, an agent's, the Overseer's, or a standing specialist's. */
export function toolSetKind(request: Pick<PluginSessionOpenRequest, "purpose" | "labels"> & { background?: boolean }): ToolSetKind | null {
  if (request.purpose !== "interactive" || request.background === true) return null;
  const labels = request.labels ?? {};
  if (labels[OVERSEER_LABEL] === "1") return "overseer";
  if (labels[SPECIALIST_LABEL]) return "specialist";
  if (labels[PARENT_LABEL] || labels[TITLE_HELPER_LABEL]) return null;
  return "agent";
}

/** Which tools this session gets: none, the check-back tool, or the Overseer's. */
export function toolsFor(request: Pick<PluginSessionOpenRequest, "purpose" | "labels"> & { background?: boolean }, sets: { agent: AgentToolDefinition[]; overseer: AgentToolDefinition[]; specialist?: AgentToolDefinition[] }): AgentToolDefinition[] {
  if (request.purpose !== "interactive" || request.background === true) return [];
  const labels = request.labels ?? {};
  if (labels[OVERSEER_LABEL] === "1") return sets.overseer;
  // Standing specialists: the agent's tools plus their own (`server/specialists.ts`).
  if (labels[SPECIALIST_LABEL]) return [...sets.agent, ...(sets.specialist ?? [])];
  // Subagents are reached through their parent; the board's helpers need nothing.
  if (labels[PARENT_LABEL] || labels[TITLE_HELPER_LABEL]) return [];
  return sets.agent;
}

/** The request with these tools added, skipping any name it already lists. */
export function withTools<Request extends { tools?: AgentToolDefinition[] }>(request: Request, tools: AgentToolDefinition[]): Request | undefined {
  if (!Array.isArray(request.tools) || tools.length === 0) return undefined;
  const taken = new Set(request.tools.map((tool) => tool.name));
  const added = tools.filter((tool) => !taken.has(tool.name));
  return added.length ? { ...request, tools: [...request.tools, ...added] } : undefined;
}

type Hooks = Pick<PluginServerContext, "before"> & Partial<Pick<PluginServerContext, "addHook">>;

/**
 * Attaches the tools at session open: `agent.open.before` (Paseo 0.15+), else
 * the legacy `agent.session_open` (a host whose request has no `tools` gets
 * none). Returns the hook's removal.
 */
export function registerBoardTools(server: Hooks, deps: {
  checkbacks: CheckbackStore;
  keeper?: PaseoKeeper;
  overseerTools: AgentToolDefinition[];
  specialistTools?: AgentToolDefinition[];
  /** Tools built at each session open (the approved skills change): added to the set this session gets. */
  extra?: (kind: ToolSetKind) => Promise<AgentToolDefinition[]>;
}): () => void {
  const sets = { agent: [checkBackLaterTool(deps.checkbacks)], overseer: deps.overseerTools, specialist: deps.specialistTools ?? [] };
  const attach = async (request: PluginSessionOpenRequest, context: PluginHookContext | undefined) => {
    deps.keeper?.seen(context?.paseo);
    const kind = toolSetKind(request);
    const extra = kind && deps.extra ? await deps.extra(kind).catch(() => []) : [];
    return withTools(request, [...toolsFor(request, sets), ...extra]);
  };
  if (typeof server.addHook === "function") {
    return server.addHook("agent.open.before", async ({ request }, context) => attach(request, context));
  }
  return server.before("agent.session_open", async ({ request }, context) => attach(request as PluginSessionOpenRequest, context) as never);
}
