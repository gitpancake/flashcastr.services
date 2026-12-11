import { flushErrorReports, reportError, startErrorReporting } from "@flashcastr/error-reporting";

export async function launchAgent(main: () => Promise<void>): Promise<void> {
  startErrorReporting("agent-invaders");
  try {
    await main();
  } catch (error) {
    console.error(error);
    reportError(error);
    await flushErrorReports();
    process.exit(1);
  }
}
