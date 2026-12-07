import axios from "axios";
import { withRetry, type RetryOptions } from "@flashcastr/resilience";
import { ProxyRotator } from "@flashcastr/proxy";
import type { DownloadedImage, ImageSource } from "./imageSource.js";

export const DOWNLOAD_RETRY: RetryOptions = { maxAttempts: 4, baseDelayMs: 1000, jitterMs: 1000 };
export const DOWNLOAD_IDLE_TIMEOUT_MS = 30_000;
// axios `timeout` alone does not bound an attempt: it starts only once a socket
// exists (never, behind a silent proxy) and is idle-only after the headers.
export const DOWNLOAD_ATTEMPT_DEADLINE_MS = 40_000;

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36",
];

function getRealisticHeaders(): Record<string, string> {
  return {
    "User-Agent": USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)],
    Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate, br",
    Connection: "keep-alive",
    "Sec-Fetch-Dest": "image",
    "Sec-Fetch-Mode": "no-cors",
  };
}

export interface AxiosImageSourceOptions {
  readonly proxyRotator?: ProxyRotator;
}

export class AxiosImageSource implements ImageSource {
  private readonly proxyRotator: ProxyRotator;

  constructor(options: AxiosImageSourceOptions = {}) {
    this.proxyRotator = options.proxyRotator ?? new ProxyRotator();
  }

  async download(imageUrl: string): Promise<DownloadedImage> {
    const headers = getRealisticHeaders();
    const { agent, proxy } = this.proxyRotator.createAgent(imageUrl);
    const agentOption = agent ? (imageUrl.startsWith("https://") ? { httpsAgent: agent } : { httpAgent: agent }) : {};

    try {
      const response = await withRetry(
        () => axios.get<ArrayBuffer>(imageUrl, {
          responseType: "arraybuffer",
          headers,
          timeout: DOWNLOAD_IDLE_TIMEOUT_MS,
          signal: AbortSignal.timeout(DOWNLOAD_ATTEMPT_DEADLINE_MS),
          maxRedirects: 5,
          validateStatus: (status) => status < 400,
          ...agentOption,
        }),
        DOWNLOAD_RETRY
      );
      return { data: response.data, contentType: String(response.headers["content-type"] ?? "image/jpeg") };
    } catch (error) {
      if (proxy) this.proxyRotator.markFailed(proxy);
      throw error;
    }
  }
}
