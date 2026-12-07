import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { createLogger } from "@flashcastr/logger";
import { ProxyRotator } from "@flashcastr/proxy";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AxiosImageSource, DOWNLOAD_ATTEMPT_DEADLINE_MS } from "../src/axiosImageSource.js";
import { fakeableAbortSignalTimeout } from "./hangingUpload.js";

const URL_WITH_CREDENTIALS = /:\/\/[^/]+:[^/]+@/;

let proxy: Server;

beforeAll(async () => {
  proxy = createServer();
  proxy.on("connect", (_request, socket) => socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n"));
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const { port } = proxy.address() as AddressInfo;
  vi.stubEnv("PROXY_LIST", `http://proxy-user:proxy-pass@127.0.0.1:${port}`);
});

afterAll(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  proxy.close();
});

async function failureAfterAllRetries(download: Promise<unknown>): Promise<unknown> {
  let isSettled = false;
  const failure = download.catch((error: unknown) => error).finally(() => (isSettled = true));
  while (!isSettled) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(1000);
  }
  return failure;
}

describe("AxiosImageSource", () => {
  it("fails with an error that logs its cause but no proxy credentials", async () => {
    const source = new AxiosImageSource({ proxyRotator: new ProxyRotator() });
    vi.useFakeTimers({ toFake: ["setTimeout"] });

    const failure = await failureAfterAllRetries(source.download("https://origin.invalid/flash.jpg"));

    const chunks: string[] = [];
    createLogger("image-engine", { write: (chunk: string) => void chunks.push(chunk) }).error("Download failed:", failure);
    const line = chunks.join("");
    expect(JSON.parse(line).err).toMatchObject({
      message: "Request failed with status code 502",
      code: "ERR_BAD_RESPONSE",
      status: 502,
    });
    expect(line).not.toMatch(URL_WITH_CREDENTIALS);
    expect(line).not.toContain("proxy-pass");
  });
});

describe("AxiosImageSource against a proxy that never answers CONNECT", () => {
  it("gives up on each attempt after DOWNLOAD_ATTEMPT_DEADLINE_MS", async () => {
    let connects = 0;
    const sockets: Duplex[] = [];
    const silentProxy = createServer();
    silentProxy.on("connect", (_request, socket) => {
      connects += 1;
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => silentProxy.listen(0, "127.0.0.1", resolve));
    vi.stubEnv("PROXY_LIST", `http://127.0.0.1:${(silentProxy.address() as AddressInfo).port}`);
    const source = new AxiosImageSource({ proxyRotator: new ProxyRotator() });
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const timeoutSignal = fakeableAbortSignalTimeout();
    try {
      const failure = await failureAfterAllRetries(source.download("https://origin.invalid/flash.jpg"));

      expect(failure).toMatchObject({ code: "ERR_CANCELED" });
      expect(timeoutSignal).toHaveBeenCalledWith(DOWNLOAD_ATTEMPT_DEADLINE_MS);
      expect(connects).toBeGreaterThan(0);
    } finally {
      timeoutSignal.mockRestore();
      vi.useRealTimers();
      sockets.forEach((socket) => socket.destroy());
      silentProxy.close();
    }
  });
});
