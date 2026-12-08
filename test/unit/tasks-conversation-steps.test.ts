import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { conversationBlocks, stepSummary, toolRowData } from "../../client/tasks/cards/conversation-steps";
import type { ConversationRow } from "../../client/tasks/data/conversation";

/**
 * This fork: the details conversation's merged steps and tool rows, after
 * Chat Polish (`client/tasks/cards/conversation-steps.ts`).
 */

const row = (seq: number, item: AgentTimelineItem): ConversationRow => ({ key: `e:${seq}`, item, seqStart: seq, seqEnd: seq });
const shell = (callId: string, command: string, status: "completed" | "failed" | "running" = "completed") =>
  ({ type: "tool_call", callId, name: "Bash", status, error: status === "failed" ? "Exit code 2\nboom" : null, detail: { type: "shell", command } }) as AgentTimelineItem;

describe("conversation blocks", () => {
  it("folds each run of thoughts and tool calls between replies into one block, and leaves a lone step as itself", () => {
    const blocks = conversationBlocks([
      row(1, { type: "user_message", text: "Go" }),
      row(2, { type: "reasoning", text: "Plan" }),
      row(3, shell("a", "ls")),
      row(4, { type: "assistant_message", text: "Looked." }),
      row(5, shell("b", "pwd")),
      row(6, { type: "assistant_message", text: "Done." }),
    ]);
    expect(blocks.map((block) => (block.type === "steps" ? `steps:${block.rows.length}` : block.row.item.type))).toEqual(["user_message", "steps:2", "assistant_message", "tool_call", "assistant_message"]);
    expect(blocks[1]!.key).toBe("e:2");
  });

  it("lets todo updates join a run but not make one, and skips a list sent again", () => {
    const todo = { type: "todo", items: [{ text: "One", completed: false }] } as AgentTimelineItem;
    const blocks = conversationBlocks([row(1, todo), row(2, todo), row(3, { type: "assistant_message", text: "Hi" }), row(4, shell("a", "ls")), row(5, { type: "todo", items: [{ text: "One", completed: true }] })]);
    expect(blocks.map((block) => block.type === "steps" ? "steps" : block.row.key)).toEqual(["e:1", "e:3", "steps"]);
  });

  it("names what a run did in Paseo's words", () => {
    const edit = { type: "tool_call", callId: "e", name: "Edit", status: "completed", error: null, detail: { type: "edit", filePath: "/a.ts" } } as AgentTimelineItem;
    expect(stepSummary([{ type: "reasoning", text: "x" }, edit, shell("a", "ls"), shell("b", "pwd")])).toBe("Thought 1 time, edited 1 file, and ran 2 commands");
  });

  it("reads a failed command's exit code and output", () => {
    const data = toolRowData(shell("a", "npm test", "failed") as Extract<AgentTimelineItem, { type: "tool_call" }>);
    expect(data).toMatchObject({ status: "failed", verb: "Ran", target: "npm test", meta: "exit 2", metaTone: "danger", detail: { kind: "output", text: "boom" } });
  });
});
