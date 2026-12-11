import { bootService } from "@flashcastr/runtime";

void bootService("neynar-engine", () => import("./service.js"));
