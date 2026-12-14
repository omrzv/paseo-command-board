import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script without types
import { redact, redactor } from "../../bin/keys.mjs";

const secrets = [{ envVar: "API", value: "sk-abcdef123456" }, { envVar: "SHORT", value: "abc" }];

describe("keys run: values never reach the output", () => {
  it("replaces each value with its name", () => {
    expect(redact("token sk-abcdef123456 done", secrets)).toBe("token ‹API› done");
    // Values under 4 characters are not redacted (they would garble ordinary text).
    expect(redact("abc", secrets)).toBe("abc");
  });

  it("catches a value split across chunks", () => {
    let out = "";
    const stream = redactor(secrets, (text: string) => { out += text; });
    for (const chunk of ["x=sk-abc", "def12", "3456\nnext sk-", "abcdef123456"]) stream.push(chunk);
    stream.end();
    expect(out).toBe("x=‹API›\nnext ‹API›");
    expect(out).not.toContain("sk-abcdef");
  });
});
