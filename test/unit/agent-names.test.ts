import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createAgentNames } from "../../server/agent-names";
import { parseInsightReply } from "../../server/insights";
import { cleanAgentName } from "../../shared/names-rpc";

describe("agent names", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

  it("keeps the first model name and lets the person replace or clear it", async () => {
    dir = mkdtempSync(join(tmpdir(), "names-"));
    const names = createAgentNames(join(dir, "agent-names.json"), () => 7);
    expect(await names.setIfMissing("a", "Checkout tax rounding")).toBe(true);
    expect(await names.setIfMissing("a", "Something else")).toBe(false);
    expect((await names.list()).a).toEqual({ name: "Checkout tax rounding", by: "auto", at: 7 });
    await names.set("a", "  Tax fix  ");
    expect((await names.list()).a?.name).toBe("Tax fix");
    await names.set("a", null);
    expect((await names.list()).a).toBeUndefined();
    // A fresh store reads the file.
    await names.set("b", "CI runners");
    expect((await createAgentNames(join(dir, "agent-names.json")).list()).b?.name).toBe("CI runners");
  });

  it("cleans quotes, end punctuation and spaces", () => {
    expect(cleanAgentName('"Lodash advisory triage."')).toBe("Lodash advisory triage");
    expect(cleanAgentName("   ")).toBeNull();
  });

  it("reads the model's name next to the insight", () => {
    expect(parseInsightReply('{"title":"T","summary":"S","name":"CI arm64 runners"}')?.name).toBe("CI arm64 runners");
    expect(parseInsightReply('{"title":"T","summary":"S"}')?.name).toBeUndefined();
  });
});
