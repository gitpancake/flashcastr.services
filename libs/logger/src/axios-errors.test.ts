import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import axios from "axios";
import { HttpProxyAgent } from "http-proxy-agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger } from "./index.js";

const URL_WITH_CREDENTIALS = /:\/\/[^/]+:[^/]+@/;

let proxy: Server;
let failure: unknown;

beforeAll(async () => {
  proxy = createServer((_request, response) => response.writeHead(502).end());
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address() as AddressInfo;
  const httpAgent = new HttpProxyAgent(`http://proxy-user:proxy-pass@127.0.0.1:${port}`);
  failure = await axios.get("http://origin.invalid/flashes", { httpAgent, proxy: false }).catch((error) => error);
});

afterAll(() => {
  proxy.close();
});

function record(...args: unknown[]): string {
  const chunks: string[] = [];
  const log = createLogger("flash-engine", { write: (chunk: string) => void chunks.push(chunk) });
  log.error(...args);
  return chunks.join("");
}

describe("logging an AxiosError from a proxied request", () => {
  it.each([
    ["as an argument", "err", () => record("Failed to fetch flashes:", failure)],
    ["as an object field", "cause", () => record("Failed to fetch flashes:", { cause: failure })],
  ])("keeps message, code and status but no proxy credentials, %s", (_shape, key, logFailure) => {
    const line = logFailure();

    expect(JSON.parse(line)[key]).toMatchObject({
      message: "Request failed with status code 502",
      code: "ERR_BAD_RESPONSE",
      status: 502,
    });
    expect(line).not.toMatch(URL_WITH_CREDENTIALS);
    expect(line).not.toContain("proxy-pass");
  });

  it("still records the error type as AxiosError", () => {
    expect(JSON.parse(record(failure)).err.type).toBe("AxiosError");
  });
});
