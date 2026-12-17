import { describe, expect, it } from "vitest";
import { AnswerWriter } from "../../src/ui/answer-writer.ts";

function render(chunks: string[], columns = 30): string {
  let output = "";
  const writer = new AnswerWriter((text) => {
    output += text;
  }, columns);
  for (const chunk of chunks) writer.push(chunk);
  writer.finish();
  return output;
}

describe("AnswerWriter", () => {
  it("indents every line", () => {
    expect(render(["one\ntwo"])).toBe("  one\n  two\n");
  });

  it("wraps at word boundaries regardless of how chunks are split", () => {
    const text = "the quick brown fox jumps over the lazy dog";
    const whole = render([text]);
    const split = render(text.split(/(?<=o)/));
    expect(whole).toBe("  the quick brown fox jumps\n  over the lazy dog\n");
    expect(split).toBe(whole);
  });

  it("keeps code indentation at the start of a line", () => {
    expect(render(["if (x) {\n    run();\n}"])).toBe("  if (x) {\n      run();\n  }\n");
  });

  it("hard-breaks words longer than a line", () => {
    const output = render(["a".repeat(60)]);
    for (const line of output.trimEnd().split("\n")) {
      expect(line.length).toBeLessThanOrEqual(29);
      expect(line.startsWith("  ")).toBe(true);
    }
  });

  it("writes nothing for empty input", () => {
    expect(render([])).toBe("");
  });
});
