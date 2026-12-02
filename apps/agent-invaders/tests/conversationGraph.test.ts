import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { InMemoryStore, MemorySaver } from "@langchain/langgraph";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { ActionLog } from "../src/actions/actionLog.js";
import type { CastDraft, FarcasterGateway } from "../src/farcaster/farcasterGateway.js";
import type { InboundCast } from "../src/farcaster/inboundCast.js";
import { buildConversationGraph } from "../src/graphs/conversation/conversationGraph.js";
import type { ConversationTools } from "../src/graphs/conversation/conversationTools.js";
import { AgentMemory } from "../src/memory/agentMemory.js";
import { createDefaultCastValidator } from "../src/validation/defaultCastValidator.js";

type Script = ReadonlyArray<AIMessage>;

const toolCall = (id: string) => new AIMessage({ content: "", tool_calls: [{ id, name: "lookup_invader_status", args: { invaderIds: ["PA_04"] } }] });
const text = (content: string) => new AIMessage({ content });

function inbound(hash: string, body: string): InboundCast {
  return { hash, threadHash: "0xthread", parentHash: null, authorFid: 7, authorUsername: "player", text: body, kind: "mention", castAt: "2026-09-16T09:00:00.000Z", receivedAt: "2026-09-16T09:00:00.000Z" };
}

function harness() {
  const published: CastDraft[] = [];
  const farcaster: FarcasterGateway = { publishCast: async (draft) => { published.push(draft); return { hash: "0xcast", fid: 1 }; }, likeCast: async () => undefined };
  const actionLog: ActionLog = { record: async () => undefined, countRecent: async () => 0 };
  const store = new InMemoryStore();
  const memory = new AgentMemory(store, () => new Date("2026-09-16T09:00:00Z"));
  const lookup = tool(async () => "PA_04 is OK, 3 points.", { name: "lookup_invader_status", description: "lookup", schema: z.object({ invaderIds: z.array(z.string()) }) });
  const tools = [lookup] as unknown as ConversationTools;
  const calls: { toolsBound: boolean }[] = [];
  let script: Script = [];
  let cursor = 0;
  const next = async (toolsBound: boolean) => {
    calls.push({ toolsBound });
    const reply = script[cursor++];
    if (!reply) throw new Error("script exhausted");
    return reply;
  };
  const model = { bindTools: () => ({ invoke: () => next(true) }), invoke: () => next(false) };
  const graph = buildConversationGraph({
    reader: { fetchThreadContext: async () => [] } as never,
    memory, tools, farcaster, actionLog,
    models: { create: () => model } as never,
    validator: createDefaultCastValidator(),
    checkpointer: new MemorySaver(),
    store,
  });
  const run = (hash: string, body: string, replies: Script, threadId = "thread:0xthread") => {
    script = replies;
    cursor = 0;
    calls.length = 0;
    return graph.invoke({ inbound: inbound(hash, body) }, { configurable: { thread_id: threadId } });
  };
  return { run, published, calls, graph };
}

function danglingToolCalls(messages: readonly unknown[]): string[] {
  const answered = new Set(messages.filter((m): m is ToolMessage => m instanceof ToolMessage).map((m) => m.tool_call_id));
  return messages.flatMap((m) => (m instanceof AIMessage ? (m.tool_calls ?? []) : [])).map((c) => c.id ?? "").filter((id) => !answered.has(id));
}

describe("conversation graph", () => {
  it("a new turn can use tools after earlier turns used the cap", async () => {
    const { run, published, calls } = harness();
    for (let turn = 0; turn < 5; turn++) {
      await run(`0xc${turn}`, "status?", [toolCall(`t${turn}a`), toolCall(`t${turn}b`), text("PA_04 is OK.")]);
    }
    const final = await run("0xlast", "status again?", [toolCall("last"), text("PA_04 is OK.")]);
    expect(calls.map((call) => call.toolsBound)).toEqual([true, true]);
    expect(final.published).toEqual({ hash: "0xcast", fid: 1 });
    expect(published).toHaveLength(6);
  });

  it("stops offering tools after the per-turn cap and still replies", async () => {
    const { run, calls } = harness();
    const replies = [...Array.from({ length: 6 }, (_, i) => toolCall(`r${i}`)), text("PA_04 is OK.")];
    const final = await run("0xc", "status?", replies);
    expect(calls.map((call) => call.toolsBound)).toEqual([true, true, true, true, true, true, false]);
    expect(final.published).toEqual({ hash: "0xcast", fid: 1 });
  });

  it("leaves no tool call without a tool result", async () => {
    const { run } = harness();
    const replies = [...Array.from({ length: 6 }, (_, i) => toolCall(`r${i}`)), toolCall("extra"), text("PA_04 is OK.")];
    const final = await run("0xc", "status?", replies);
    expect(danglingToolCalls(final.messages)).toEqual([]);
  });

  it("rejects an ungrounded id again after an editor note names it", async () => {
    const { run, published } = harness();
    const final = await run("0xc", "hello", [text("PA_999 is fine."), text("PA_999 is fine."), text("PA_999 is fine.")]);
    expect(final.attempts).toBe(3);
    expect(final.published).toBeNull();
    expect(published).toHaveLength(0);
  });

  it("keeps rejecting an id named by an editor note saved in an earlier turn", async () => {
    const { run, published } = harness();
    await run("0xc1", "hello", [text("PA_999 is fine."), text("PA_999 is fine."), text("PA_999 is fine.")]);
    const final = await run("0xc2", "hello again", [text("PA_999 is fine."), text("PA_999 is fine."), text("PA_999 is fine.")]);
    expect(final.published).toBeNull();
    expect(published).toHaveLength(0);
  });

  it("accepts an id returned by a tool", async () => {
    const { run, published } = harness();
    await run("0xc", "how is it?", [toolCall("a"), text("PA_04 is OK.")]);
    expect(published[0]?.text).toContain("PA_04");
  });

  it("accepts an id from the inbound cast", async () => {
    const { run, published } = harness();
    await run("0xc", "what about LDN_12?", [text("LDN_12 is not in the catalogue.")]);
    expect(published[0]?.text).toContain("LDN_12");
  });
});
