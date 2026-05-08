import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as gemini from "../src/providers/gemini.js";
import { handleGenerateText } from "../src/tools/generateText.js";

describe("generate_text tool", () => {
  let spy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    spy = vi.spyOn(gemini, "generateText").mockResolvedValue({
      text: "mocked response",
      model: "gemini-2.5-flash",
      usage: { promptTokens: 5, completionTokens: 3 },
    });
  });

  afterEach(() => {
    spy.mockRestore();
  });

  it("uses default model when none provided", async () => {
    const result = await handleGenerateText({ prompt: "hi" });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "hi" }),
    );
    expect(result.content[0]?.text).toBe("mocked response");
    expect(result.structuredContent?.model).toBe("gemini-2.5-flash");
  });

  it("passes through explicit model id", async () => {
    await handleGenerateText({
      prompt: "hi",
      model: "gemini-2.0-flash",
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gemini-2.0-flash" }),
    );
  });

  it("passes through system, temperature, and max_output_tokens", async () => {
    await handleGenerateText({
      prompt: "hi",
      system: "you are a tester",
      temperature: 0.3,
      max_output_tokens: 100,
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        system: "you are a tester",
        temperature: 0.3,
        maxOutputTokens: 100,
      }),
    );
  });
});
