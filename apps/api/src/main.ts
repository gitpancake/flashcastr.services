import { bootService } from "@flashcastr/runtime";

void bootService("api", () => import("./service.js"));
