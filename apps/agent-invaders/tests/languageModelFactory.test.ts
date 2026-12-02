import { afterEach, describe, expect, it, vi } from "vitest";
import { FireworksModelFactory } from "../src/llm/languageModelFactory.js";

const completionResponse = {
  id: "cmpl-1",
  object: "chat.completion",
  created: 0,
  model: "accounts/fireworks/models/glm-5p3",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

async function captureRequestBody(purpose: "compose" | "converse"): Promise<Record<string, unknown>> {
  const bodies: Record<string, unknown>[] = [];
  const stubFetch = async (_url: unknown, init?: { body?: unknown }) => {
    bodies.push(JSON.parse(String(init?.body)));    return new Response(JSON.stringify(completionResponse), { status: 200, headers: { "content-type": "application/json" } });
  };
  vi.stubGlobal("fetch", stubFetch);
  const factory = new FireworksModelFactory({
    FIREWORKS_API_KEY: "test-key",
    FIREWORKS_MODEL: "accounts/fireworks/models/glm-5p3",
    FIREWORKS_BASE_URL: "https://fireworks.test/inference/v1",
  });
  await factory.create(purpose).invoke("hello");
  return bodies[0];
}

describe("FireworksModelFactory", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends low reasoning effort for compose and converse", async () => {
    expect((await captureRequestBody("compose")).reasoning_effort).toBe("low");
    expect((await captureRequestBody("converse")).reasoning_effort).toBe("low");
  });
});
