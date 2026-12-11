import * as Sentry from "@sentry/node";
import { withoutRequestInternals } from "@flashcastr/logger";

export interface ErrorReportingOverrides {
  transport?: NonNullable<Sentry.NodeOptions["transport"]>;
  integrations?: NonNullable<Sentry.NodeOptions["integrations"]>;
}

const FLUSH_TIMEOUT_MS = 2000;

let isReporting = false;

export function startErrorReporting(service: string, overrides: ErrorReportingOverrides = {}): void {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn || isReporting) return;
  isReporting = true;
  Sentry.init({
    dsn,
    environment: process.env.RAILWAY_ENVIRONMENT_NAME,
    defaultIntegrations: false,
    enableRuntimeChannelInjection: false,
    initialScope: { tags: { service } },
    ...overrides,
  });
}

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === "string") return new Error(value);
  return new Error(`Non-Error value reported: ${typeof value}`);
}

export function reportError(error: unknown, context: Record<string, string | number> = {}): void {
  if (!isReporting) return;
  Sentry.captureException(withoutRequestInternals(toError(error)), { tags: context });
}

export async function flushErrorReports(): Promise<void> {
  if (!isReporting) return;
  await Sentry.flush(FLUSH_TIMEOUT_MS);
}
