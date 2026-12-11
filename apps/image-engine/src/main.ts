import { bootService } from "@flashcastr/runtime";

void bootService("image-engine", () => import("./service.js"));
