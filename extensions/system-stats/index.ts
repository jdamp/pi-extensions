import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { Type } from "typebox";
import * as os from "node:os";

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "system_stats",
    label: "System Stats",
    description: "Get basic system statistics like memory and uptime",
    promptSnippet: "Check system load, memory, and uptime",
    parameters: Type.Object({}),
    async execute(_toolCallId, _params, _signal, _onUpdate, _ctx) {
      const stats = {
        platform: os.platform(),
        release: os.release(),
        uptime: os.uptime(),
        totalMemory: os.totalmem(),
        freeMemory: os.freemem(),
        cpus: os.cpus().length,
      };

      return {
        content: [{ type: "text", text: JSON.stringify(stats, null, 2) }],
        details: stats,
      };
    },
  });
}