import type { TaskCard } from "../model";

/**
 * This fork: whether the board's own filter leaves a card out of the lanes.
 * A search shows everything it finds. An agent another agent started (or a
 * subtask of one), and a subtask Paseo links to a parent other than the
 * Assistant, hide unless agent-started ones are shown; any card hides when
 * its project (its parent's, for a subtask) is switched off.
 */
export function boardHides(
  card: Pick<TaskCard, "id" | "parent" | "subagent">,
  state: {
    projectOf: ReadonlyMap<string, { id: string }>;
    spawned: ReadonlyMap<string, string | null>;
    hiddenProjects: readonly string[];
    showSpawned: boolean;
    searching: boolean;
    noProject: string;
    /** The Assistant: the agents it starts are the person's own tasks and stay. */
    assistantId?: string | null;
  },
): boolean {
  if (state.searching) return false;
  const parentId = card.parent?.id ?? null;
  if (!state.showSpawned && (state.spawned.has(card.id) || (parentId !== null && state.spawned.has(parentId)))) return true;
  // A subtask Paseo links to its parent reports to it, and shows in that card's subtasks.
  if (!state.showSpawned && parentId !== null && !card.subagent && !card.parent?.detached && parentId !== state.assistantId) return true;
  if (state.hiddenProjects.length === 0) return false;
  const project = state.projectOf.get(card.id) ?? (parentId ? state.projectOf.get(parentId) : undefined);
  return state.hiddenProjects.includes(project?.id ?? state.noProject);
}
