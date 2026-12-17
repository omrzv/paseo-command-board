import { describe, expect, it } from "vitest";
import { projectInk } from "../../client/tasks/project-colors";

describe("projectInk", () => {
  it("keeps colours on dark and darkens pale ones on light", () => {
    expect(projectInk("#f2c94c", true)).toBe("#f2c94c");
    const ink = projectInk("#f2c94c", false);
    expect(parseInt(ink.slice(1, 3), 16)).toBeLessThan(0xf2 * 0.8);
    expect(projectInk("not a colour", false)).toBe("not a colour");
  });
});
