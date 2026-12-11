import { createTransport } from "@sentry/node";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import axios from "axios";
import { HttpProxyAgent } from "http-proxy-agent";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const FAKE_DSN = "https://abc123@o1.ingest.sentry.io/1";

let sentEnvelopes: string[];

function recordingTransport(options: Parameters<typeof createTransport>[0]) {
  return createTransport(options, async (request) => {
    sentEnvelopes.push(typeof request.body === "string" ? request.body : new TextDecoder().decode(request.body));
    return { statusCode: 200 };
  });
}

async function loadErrorReporting() {
  vi.resetModules();
  return import("./index.js");
}

function sentEvents(): Array<Record<string, any>> {
  return sentEnvelopes.flatMap((envelope) =>
    envelope
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line))
      .filter((item) => item.exception !== undefined)
  );
}

beforeEach(() => {
  sentEnvelopes = [];
  process.env.SENTRY_DSN = FAKE_DSN;
});

afterEach(() => {
  delete process.env.SENTRY_DSN;
  delete process.env.RAILWAY_ENVIRONMENT_NAME;
});

describe("startErrorReporting", () => {
  it("keeps the first client when started again for the same process", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    startErrorReporting("api", { transport: recordingTransport });
    const secondTransportBodies: unknown[] = [];
    startErrorReporting("api", {
      transport: (options) =>
        createTransport(options, async (request) => {
          secondTransportBodies.push(request.body);
          return { statusCode: 200 };
        }),
    });

    reportError(new Error("NEYNAR_API_KEY is not defined in environment"));
    await flushErrorReports();

    expect(sentEvents()).toHaveLength(1);
    expect(secondTransportBodies).toEqual([]);
  });
});

describe("reportError", () => {
  it("sends the error tagged with the service name", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    startErrorReporting("flash-engine", { transport: recordingTransport });

    reportError(new Error("pin failed"));
    await flushErrorReports();

    const [event] = sentEvents();
    expect(event.tags).toMatchObject({ service: "flash-engine" });
    expect(event.exception.values[0]).toMatchObject({ type: "Error", value: "pin failed" });
  });

  it("wraps a value that is not an Error", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    startErrorReporting("api", { transport: recordingTransport });

    reportError("connection refused");
    await flushErrorReports();

    expect(sentEvents()[0].exception.values[0]).toMatchObject({ type: "Error", value: "connection refused" });
  });
  it("wraps a plain object without sending its fields", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    startErrorReporting("api", { transport: recordingTransport });

    reportError({ proxyUrl: "http://proxy-user:proxy-pass@proxy.invalid" });
    await flushErrorReports();

    expect(sentEvents()[0].exception.values[0].type).toBe("Error");
    expect(sentEnvelopes.join("\n")).not.toContain("proxy-pass");
  });
  it("tags the event with the context it was given", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    startErrorReporting("neynar-engine", { transport: recordingTransport });

    reportError(new Error("cast failed"), { flash_id: 42, stage: "cast", attempts: 5 });
    await flushErrorReports();

    expect(sentEvents()[0].tags).toMatchObject({ service: "neynar-engine", flash_id: 42, stage: "cast", attempts: 5 });
  });
  it("sends nothing and never throws when SENTRY_DSN is unset", async () => {
    delete process.env.SENTRY_DSN;
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();

    reportError(new Error("before start"));
    await flushErrorReports();
    startErrorReporting("flash-engine", { transport: recordingTransport });
    reportError(new Error("after start"));
    await flushErrorReports();

    expect(sentEnvelopes).toEqual([]);
  });
  it("names the Railway environment on the event", async () => {
    process.env.RAILWAY_ENVIRONMENT_NAME = "staging";
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    startErrorReporting("api", { transport: recordingTransport });

    reportError(new Error("boom"));
    await flushErrorReports();

    expect(sentEvents()[0].environment).toBe("staging");
  });
  it("stops waiting on a transport that never answers after two seconds", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    const silentTransport = (options: Parameters<typeof createTransport>[0]) =>
      createTransport(options, () => new Promise(() => undefined));
    startErrorReporting("api", { transport: silentTransport });

    reportError(new Error("network is down"));
    const startedAt = Date.now();
    await flushErrorReports();

    expect(Date.now() - startedAt).toBeLessThan(2500);
  }, 10_000);
});

describe("reportError with an AxiosError from a proxied request", () => {
  let proxy: Server;

  beforeAll(async () => {
    proxy = createServer((_request, response) => response.writeHead(502).end());
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  });

  function proxiedFailure(): Promise<unknown> {
    const { port } = proxy.address() as AddressInfo;
    const httpAgent = new HttpProxyAgent(`http://proxy-user:proxy-pass@127.0.0.1:${port}`);
    return axios
      .get("http://origin.invalid/flashes", { httpAgent, proxy: false, headers: { Authorization: "Bearer secret-token" } })
      .catch((error) => error);
  }

  afterAll(() => {
    proxy.close();
  });

  it("sends no proxy URL, password or Authorization header", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    startErrorReporting("image-engine", { transport: recordingTransport });

    reportError(await proxiedFailure());
    await flushErrorReports();

    const envelope = sentEnvelopes.join("\n");
    expect(sentEvents()[0].exception.values[0].value).toBe("Request failed with status code 502");
    expect(envelope).not.toMatch(/:\/\/[^/]+:[^/]+@/);
    expect(envelope).not.toContain("proxy-pass");
    expect(envelope).not.toContain("secret-token");
    expect(envelope).not.toMatch(/authorization/i);
  });

  it("scrubs the error even when an integration reads its own properties", async () => {
    const { startErrorReporting, reportError, flushErrorReports } = await loadErrorReporting();
    const { extraErrorDataIntegration } = await import("@sentry/node");
    startErrorReporting("image-engine", {
      transport: recordingTransport,
      integrations: [extraErrorDataIntegration({ depth: 6 })],
    });

    reportError(await proxiedFailure());
    await flushErrorReports();

    const envelope = sentEnvelopes.join("\n");
    expect(sentEvents()[0].exception.values[0].value).toBe("Request failed with status code 502");
    expect(envelope).not.toContain("proxy-pass");
    expect(envelope).not.toContain("secret-token");
  });
});
