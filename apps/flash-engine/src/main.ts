import { bootService } from "@flashcastr/runtime";

void bootService("flash-engine", () => import("./service.js"));
