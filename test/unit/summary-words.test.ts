import { describe, expect, it } from "vitest";
import { clampWords } from "../../client/tasks/summary-words";

describe("clampWords", () => {
  it("keeps short summaries and cuts long ones at ten words", () => {
    expect(clampWords("Fixing the login bug; needs your review.")).toBe("Fixing the login bug; needs your review.");
    expect(clampWords("Drafting the context files and skills for HERO's Research Lab, from the lab repos")).toBe("Drafting the context files and skills for HERO's Research Lab…");
  });
});
