import { healthChecks, startApi } from "./server.js";
import { runService } from "@flashcastr/runtime";
import { intEnv } from "@flashcastr/config";

import { registry } from "./metrics.js";

runService("api", {
  registry,
  metricsPort: intEnv("METRICS_PORT", 9094),
  healthChecks,
  start: startApi,
});
