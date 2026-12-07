import { afterEach, describe, expect, it, vi } from "vitest";

const FIRST = "http://user:pass@first.invalid:8001";
const SECOND = "http://user:pass@second.invalid:8002";

async function rotatorFor(proxyList: string) {
  vi.stubEnv("PROXY_LIST", proxyList);
  vi.stubEnv("FALLBACK_PROXY_LIST", "");
  const { ProxyRotator } = await import("./index.js");
  return new ProxyRotator();
}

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

  it("keeps using a proxy until its third failure, then skips it", async () => {
    const rotator = await rotatorFor(`${FIRST},${SECOND}`);
    const first = rotator.getNextProxy()!;

    rotator.markFailed(first);
    rotator.markFailed(first);
    const afterTwoFailures = [rotator.getNextProxy()?.host, rotator.getNextProxy()?.host];
    rotator.markFailed(first);
    const afterThreeFailures = [rotator.getNextProxy()?.host, rotator.getNextProxy()?.host];

    expect(afterTwoFailures).toEqual(["second.invalid", "first.invalid"]);
    expect(afterThreeFailures).toEqual(["second.invalid", "second.invalid"]);
  });

  it("resets the failure counts once every proxy is exhausted", async () => {
    const rotator = await rotatorFor(`${FIRST},${SECOND}`);
    const proxies = [rotator.getNextProxy()!, rotator.getNextProxy()!];
    for (const proxy of proxies) {
      for (let failure = 0; failure < 3; failure++) rotator.markFailed(proxy);
    }

    const onExhaustion = rotator.getNextProxy()?.host;
    const afterReset = [rotator.getNextProxy()?.host, rotator.getNextProxy()?.host];

    expect(onExhaustion).toBe("first.invalid");
    expect(afterReset).toEqual(["first.invalid", "second.invalid"]);
  });

  it("yields no proxies when any entry of PROXY_LIST is malformed", async () => {
    const rotator = await rotatorFor(`${FIRST},not a url`);

    expect(rotator.count).toBe(0);
    expect(rotator.getNextProxy()).toBeNull();
  });
});
