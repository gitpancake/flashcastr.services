import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("ProxyRotator", () => {
  it("reports an unparseable proxy list without echoing its credentials", async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });
    vi.stubEnv("PROXY_LIST", "http://proxy-user:proxy-pass@proxy.invalid:not-a-port");
    const { ProxyRotator } = await import("./index.js");

    new ProxyRotator();

    expect(written.join("")).toContain("Error parsing proxy list");
    expect(written.join("")).not.toContain("proxy-pass");
  });
});
