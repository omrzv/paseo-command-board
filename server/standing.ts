import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { AgentToolDefinition, PluginServerContext } from "@getpaseo/plugin/server";
import {
  routinesListRpc, routinesRunNowRpc, routinesSetEnabledRpc, skillsListRpc, skillsReviewRpc, specialistsListRpc, specialistsOpenRpc, specialistsPauseRpc,
  type Routine,
} from "../shared/standing-rpc";
import type { PaseoKeeper } from "./checkbacks";
import type { ToolSetKind } from "./board-tools";
import { createRoutineRunner, routineView, type RoutineStore, type RunTarget } from "./routines";
import { learnTool, skillTool, type SkillLibrary } from "./skills";
import { registerSpecialistHooks, specialistMemoryTool, type Specialists } from "./specialists";
import type { createTodoStore } from "./todos";

/**
 * Glue for the standing work: the board's RPCs, the routine runner (timer and
 * loopback webhooks) and the tools built at session open.
 */

/** The Paseo CLI: `PASEO_BIN`, else the installer's place, else PATH. */
export function paseoBin(): string {
  if (process.env.PASEO_BIN) return process.env.PASEO_BIN;
  const local = join(homedir(), ".local", "bin", "paseo");
  return existsSync(local) ? local : "paseo";
}

/** `paseo schedule run-once <id>`; the plugin API has no schedule calls. 60 s at most (the CLI can hang). */
export function runPaseoSchedule(scheduleId: string): Promise<{ ok: boolean; note: string }> {
  return new Promise((resolve) => {
    execFile(paseoBin(), ["schedule", "run-once", scheduleId, "--json"], { timeout: 60_000 }, (error, stdout, stderr) => {
      if (error) resolve({ ok: false, note: `paseo schedule run-once failed: ${(stderr || error.message).trim().slice(0, 200)}` });
      else resolve({ ok: true, note: `Ran Paseo schedule ${scheduleId}. ${stdout.trim().slice(0, 150)}` });
    });
  });
}

export function registerStanding(server: PluginServerContext, deps: {
  keeper: PaseoKeeper;
  skills: SkillLibrary;
  specialists: Specialists;
  routines: RoutineStore;
  todos: ReturnType<typeof createTodoStore>;
  runSchedule?: (scheduleId: string) => Promise<{ ok: boolean; note: string }>;
  /** Tools every agent and specialist also gets (the artifact bank's search and add). */
  sharedTools?: AgentToolDefinition[];
}): { extraTools: (kind: ToolSetKind) => Promise<AgentToolDefinition[]>; specialistTools: AgentToolDefinition[]; stop: () => void } {
  const runSchedule = deps.runSchedule ?? runPaseoSchedule;

  const run: RunTarget = async (routine: Routine, message: string) => {
    if (routine.target.kind === "paseo-schedule") return runSchedule(routine.target.scheduleId);
    const paseo = deps.keeper.current();
    if (!paseo) return { ok: false, note: "Paseo is not connected yet; open the board once after a daemon restart." };
    const { agentId } = await deps.specialists.hand(paseo, routine.target.slug, message);
    return { ok: true, note: `Sent to ${routine.target.slug} (${agentId.slice(0, 8)}).` };
  };
  const runner = createRoutineRunner({ store: deps.routines, run });
  const stopRunner = runner.start();

  const learn = learnTool(deps.skills, async ({ name, slug, created }) => {
    await deps.todos.add({ title: `Review skill: ${name}`.slice(0, 200), notes: `An agent ${created ? "proposed a new skill" : "proposed a change to"} "${slug}". Approve or reject it in Specialists › Skills on the board, or: node bin/board.mjs skills show ${slug}` });
  });
  const specialistTools = [specialistMemoryTool(deps.specialists)];

  const extraTools = async (kind: ToolSetKind): Promise<AgentToolDefinition[]> => {
    const skill = skillTool(await deps.skills.active());
    // The Assistant has the shared tools in its own set already.
    const shared = kind === "overseer" ? [] : deps.sharedTools ?? [];
    return [learn, ...(skill ? [skill] : []), ...shared];
  };

  server.handle(skillsListRpc, async () => ({ skills: await deps.skills.views() }));
  server.handle(skillsReviewRpc, async ({ slug, action }) => {
    try {
      await deps.skills.review(slug, action);
      return { ok: true, error: null };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });

  server.handle(routinesListRpc, async () => {
    const status = runner.status();
    return { routines: (await deps.routines.list()).map((routine) => routineView(routine)), listening: status.listening, error: status.error };
  });
  server.handle(routinesSetEnabledRpc, async ({ id, enabled }) => {
    const ok = await deps.routines.setEnabled(id, enabled);
    return { ok, error: ok ? null : `No routine "${id}".` };
  });
  server.handle(routinesRunNowRpc, async ({ id }, context) => {
    deps.keeper.seen(context?.paseo);
    const routine = await deps.routines.get(id);
    if (!routine) return { ok: false, note: `No routine "${id}".` };
    return runner.fire(routine, "manual");
  });

  server.handle(specialistsListRpc, async (_input, context) => {
    deps.keeper.seen(context?.paseo);
    return { specialists: await deps.specialists.list() };
  });
  server.handle(specialistsOpenRpc, async ({ slug }, context) => {
    deps.keeper.seen(context?.paseo);
    try {
      return { ok: true, agentId: await deps.specialists.open(context.paseo, slug), error: null };
    } catch (error) {
      return { ok: false, agentId: null, error: error instanceof Error ? error.message : String(error) };
    }
  });
  server.handle(specialistsPauseRpc, async ({ slug, paused }) => {
    const ok = await deps.specialists.setPaused(slug, paused);
    return { ok, error: ok ? null : `No specialist "${slug}".` };
  });

  const removers = registerSpecialistHooks(server, deps.specialists);
  return {
    extraTools,
    specialistTools,
    stop: () => {
      stopRunner();
      for (const remove of removers) remove();
    },
  };
}
