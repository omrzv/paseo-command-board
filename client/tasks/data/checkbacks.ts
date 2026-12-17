import { useSyncExternalStore } from "react";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { type Checkback, type CheckbackKind, checkbacksAddRpc, checkbacksCancelRpc, checkbacksListRpc } from "../../../shared/checkbacks-rpc";
import { overseerOpenRpc, overseerStatusRpc } from "../../../shared/overseer-rpc";
import { specialistsListRpc } from "../../../shared/standing-rpc";
import { channelLinksListRpc } from "../../../shared/channel-links-rpc";
import { agentNamesListRpc } from "../../../shared/names-rpc";
import { spawnedListRpc } from "../../../shared/spawned-rpc";
import { type BoardProject, projectsAssignRpc, projectsListRpc, projectsRemoveRpc, projectsSaveRpc } from "../../../shared/projects-rpc";

/**
 * This fork: the board's copy of the server's pending check-backs and the
 * Overseer's agent id, read every 30 s and after each change. One reader for
 * every card's clock and the details' list (`startCheckbacks`, from
 * `chunk/entry.ts`).
 */

const POLL_MS = 30_000;
const EMPTY: readonly Checkback[] = [];

/** `specialists`: agent id → the standing specialist's name (`server/specialists.ts`), for the card's mark. */
type Snapshot = { byAgent: ReadonlyMap<string, readonly Checkback[]>; overseerId: string | null; specialists: ReadonlyMap<string, string>; /** agent id → its linked Slack channels (`server/channel-links.ts`). */ channels: ReadonlyMap<string, readonly string[]>; /** agent id → its fixed board name (`server/agent-names.ts`). */ names: ReadonlyMap<string, string>; /** The board's projects (`server/board-projects.ts`), in order. */ projects: readonly BoardProject[]; /** agent id → its project. */ projectOf: ReadonlyMap<string, BoardProject>; /** Agents other agents started → the agent that did, when known (`server/spawned.ts`). */ spawned: ReadonlyMap<string, string | null> };

let client: Pick<PluginClientContext, "rpc"> | null = null;
let snapshot: Snapshot = { byAgent: new Map(), overseerId: null, specialists: new Map(), channels: new Map(), names: new Map(), projects: [], projectOf: new Map(), spawned: new Map() };
const listeners = new Set<() => void>();
let reading: Promise<void> | null = null;

function publish(next: Snapshot) {
  snapshot = next;
  for (const listener of listeners) listener();
}

let timer: ReturnType<typeof setInterval> | null = null;

/** Reads only while something on screen shows the data: an off board reads nothing. */
function poll(on: boolean) {
  if (on && !timer && client) {
    void refreshCheckbacks();
    timer = setInterval(() => void refreshCheckbacks(), POLL_MS);
  } else if (!on && timer) {
    clearInterval(timer);
    timer = null;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  poll(true);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) poll(false);
  };
}

/** Groups the pending check-backs by agent, soonest first. */
export function groupCheckbacks(list: readonly Checkback[]): Map<string, Checkback[]> {
  const byAgent = new Map<string, Checkback[]>();
  for (const item of [...list].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))) {
    const entry = byAgent.get(item.agentId);
    if (entry) entry.push(item);
    else byAgent.set(item.agentId, [item]);
  }
  return byAgent;
}

/** Reads both again now; concurrent asks share one read. */
export function refreshCheckbacks(): Promise<void> {
  const rpc = client?.rpc.bind(client);
  if (!rpc) return Promise.resolve();
  reading ??= (async () => {
    try {
      const [list, overseer, specialists, links, names, projects, spawned] = await Promise.all([
        rpc(checkbacksListRpc, {}).then((result) => result.checkbacks, () => null),
        rpc(overseerStatusRpc, {}).then((result) => result.agentId, () => undefined),
        rpc(specialistsListRpc, {}).then((result) => result.specialists, () => null),
        rpc(channelLinksListRpc, {}).then((result) => result.links, () => null),
        rpc(agentNamesListRpc, {}).then((result) => result.names, () => null),
        rpc(projectsListRpc, {}).then((result) => result, () => null),
        rpc(spawnedListRpc, {}).then((result) => result.spawned, () => null),
      ]);
      publish({
        byAgent: list ? groupCheckbacks(list) : snapshot.byAgent,
        overseerId: overseer === undefined ? snapshot.overseerId : overseer,
        specialists: Array.isArray(specialists) ? new Map(specialists.flatMap((entry) => (entry.agentId ? [[entry.agentId, entry.name] as const] : []))) : snapshot.specialists,
        channels: Array.isArray(links) ? channelsByAgent(links, specialists ?? []) : snapshot.channels,
        names: names ? new Map(Object.entries(names).map(([id, entry]) => [id, entry.name])) : snapshot.names,
        spawned: spawned && typeof spawned === "object" ? new Map(Object.entries(spawned).map(([id, entry]) => [id, entry.parentId ?? null])) : snapshot.spawned,
        ...(projects && Array.isArray(projects.projects) && projects.assign && typeof projects.assign === "object" ? projectSnapshot(projects.projects, projects.assign) : { projects: snapshot.projects, projectOf: snapshot.projectOf }),
      });
    } finally {
      reading = null;
    }
  })();
  return reading;
}

/** Points the reader at this host's plugin server; it reads once a card or the details show the data. Returns the cleanup. */
export function startCheckbacks(next: Pick<PluginClientContext, "rpc">): () => void {
  client = next;
  if (listeners.size > 0) poll(true);
  return () => {
    if (client !== next) return;
    poll(false);
    client = null;
  };
}

export function useAgentCheckbacks(agentId: string): readonly Checkback[] {
  return useSyncExternalStore(subscribe, () => snapshot.byAgent.get(agentId) ?? EMPTY, () => EMPTY);
}

export function useOverseerId(): string | null {
  return useSyncExternalStore(subscribe, () => snapshot.overseerId, () => null);
}

/** The projects and each agent's project, as the snapshot keeps them. */
export function projectSnapshot(projects: readonly BoardProject[], assign: Readonly<Record<string, { projectId: string }>>): Pick<Snapshot, "projects" | "projectOf"> {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const projectOf = new Map<string, BoardProject>();
  for (const [agentId, entry] of Object.entries(assign)) {
    const project = byId.get(entry.projectId);
    if (project) projectOf.set(agentId, project);
  }
  return { projects, projectOf };
}

/** Agents other agents started → the agent that did (null: not known). */
export function useSpawned(): ReadonlyMap<string, string | null> {
  return useSyncExternalStore(subscribe, () => snapshot.spawned, () => snapshot.spawned);
}

/** The board project of this agent, else undefined. */
export function useAgentProject(agentId: string | null | undefined): BoardProject | undefined {
  return useSyncExternalStore(subscribe, () => (agentId ? snapshot.projectOf.get(agentId) : undefined), () => undefined);
}

/** Every agent's project. */
export function useProjectMap(): ReadonlyMap<string, BoardProject> {
  return useSyncExternalStore(subscribe, () => snapshot.projectOf, () => snapshot.projectOf);
}

/** The board project of this agent now (search, sorting). */
export function agentProjectOf(agentId: string): BoardProject | undefined {
  return snapshot.projectOf.get(agentId);
}

const NO_PROJECTS: readonly BoardProject[] = [];

/** Every board project, in the order they were made. */
export function useBoardProjects(): readonly BoardProject[] {
  return useSyncExternalStore(subscribe, () => snapshot.projects, () => NO_PROJECTS);
}

/** How many agents each project has. */
export function useProjectCounts(): ReadonlyMap<string, number> {
  const projectOf = useSyncExternalStore(subscribe, () => snapshot.projectOf, () => snapshot.projectOf);
  const counts = new Map<string, number>();
  for (const project of projectOf.values()) counts.set(project.id, (counts.get(project.id) ?? 0) + 1);
  return counts;
}

async function projectCall<T extends { ok: boolean; error: string | null }>(call: (rpc: PluginClientContext["rpc"]) => Promise<T>): Promise<T | { ok: false; error: string }> {
  if (!client) return { ok: false, error: "The board is not connected." };
  try {
    const result = await call(client.rpc.bind(client) as PluginClientContext["rpc"]);
    await refreshCheckbacks();
    return result;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Moves an agent to a project (null: none). */
export function assignProject(agentId: string, projectId: string | null) {
  return projectCall((rpc) => rpc(projectsAssignRpc, { agentId, projectId }));
}

/** Creates a project (no id) or renames / recolours one. */
export function saveProject(input: { id?: string; name: string; color?: string }) {
  return projectCall((rpc) => rpc(projectsSaveRpc, input));
}

export function removeProject(id: string) {
  return projectCall((rpc) => rpc(projectsRemoveRpc, { id }));
}

/** The board's fixed name for this agent now, for search. */
export function agentNameOf(agentId: string): string | undefined {
  return snapshot.names.get(agentId);
}

/** Every agent's fixed board name (agent id → name). */
export function useAgentNames(): ReadonlyMap<string, string> {
  return useSyncExternalStore(subscribe, () => snapshot.names, () => snapshot.names);
}

/** The board's fixed name for this agent, else undefined. */
export function useAgentName(agentId: string): string | undefined {
  return useSyncExternalStore(subscribe, () => snapshot.names.get(agentId), () => undefined);
}

/** Each agent's linked channels: direct links, and a specialist's links on its current agent. */
export function channelsByAgent(links: ReadonlyArray<{ channelName: string; enabled: boolean; target: { kind: "agent"; agentId: string } | { kind: "specialist"; slug: string } }>, specialists: ReadonlyArray<{ slug: string; agentId: string | null }>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const agentOfSpecialist = new Map(specialists.map((entry) => [entry.slug, entry.agentId] as const));
  for (const link of links) {
    if (!link.enabled) continue;
    const agentId = link.target.kind === "agent" ? link.target.agentId : agentOfSpecialist.get(link.target.slug);
    if (!agentId) continue;
    out.set(agentId, [...(out.get(agentId) ?? []), link.channelName]);
  }
  return out;
}

const NO_CHANNELS: readonly string[] = [];
/** The Slack channels linked to this agent. */
export function useAgentChannels(agentId: string): readonly string[] {
  return useSyncExternalStore(subscribe, () => snapshot.channels.get(agentId) ?? NO_CHANNELS, () => NO_CHANNELS);
}

/** The standing specialist this agent is, by name, else null. */
export function useSpecialistName(agentId: string): string | null {
  return useSyncExternalStore(subscribe, () => snapshot.specialists.get(agentId) ?? null, () => null);
}

function requireClient() {
  if (!client) throw new Error("The board is not connected to its plugin server.");
  return client;
}

export async function addCheckback(input: { agentId: string; kind: CheckbackKind; dueAt: string; message?: string }): Promise<Checkback> {
  const result = await requireClient().rpc(checkbacksAddRpc, input);
  if (!result.ok || !result.checkback) throw new Error(result.error ?? "Could not schedule it.");
  await refreshCheckbacks();
  return result.checkback;
}

export async function cancelCheckback(id: string): Promise<void> {
  await requireClient().rpc(checkbacksCancelRpc, { id });
  await refreshCheckbacks();
}

export async function openOverseer(): Promise<{ agentId: string; created: boolean }> {
  const result = await requireClient().rpc(overseerOpenRpc, {});
  if (!result.ok || !result.agentId) throw new Error(result.error ?? "Could not start the Overseer.");
  publish({ ...snapshot, overseerId: result.agentId });
  return { agentId: result.agentId, created: result.created };
}

/** Tests: forget the client and what it read. */
export function resetCheckbacksForTest(): void {
  poll(false);
  client = null;
  reading = null;
  snapshot = { byAgent: new Map(), overseerId: null, specialists: new Map(), channels: new Map(), names: new Map(), projects: [], projectOf: new Map(), spawned: new Map() };
}
