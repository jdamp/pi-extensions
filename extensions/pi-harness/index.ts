import {
  ExtensionRunner,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
} from "@mariozechner/pi-coding-agent";
import { Type } from "@sinclair/typebox";

type HarnessAction = "status" | "wait_idle" | "reload" | "new" | "compact";

type PendingAction = {
  type: "reload" | "new";
  queuedAt: number;
  timeoutMs: number;
};

type HarnessPatchedContext = ExtensionContext & {
  __runExtensionCommand?: (text: string) => Promise<void>;
};

type HarnessState = {
  agentRunning: boolean;
  activeNonHarnessToolCalls: Set<string>;
  activeHarnessToolCalls: Set<string>;
  lastAgentStartAt: number | null;
  lastAgentEndAt: number | null;
  lastActivityAt: number;
  lastStop: "none" | "session_shutdown";
  pendingAction: PendingAction | null;
  pendingActionRunner: boolean;
};

const STABLE_IDLE_WINDOW_MS = 1_000;
const WAIT_IDLE_TIMEOUT_MS = 30_000;
const RELOAD_TIMEOUT_MS = 3_000;
const NEW_TIMEOUT_MS = 3_000;
const COMPACT_TIMEOUT_MS = 30_000;
const POLL_MS = 100;
const HARNESS_BOOT_ID = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
const HARNESS_STARTED_AT = Date.now();
const HARNESS_PATCH_FLAG = "__harnessCommandBridgePatched";

function installHarnessCommandBridgePatch() {
  const proto = ExtensionRunner.prototype as ExtensionRunner & Record<string, unknown>;
  if (proto[HARNESS_PATCH_FLAG]) return;

  const originalCreateContext = proto.createContext as (() => ExtensionContext) | undefined;
  if (typeof originalCreateContext !== "function") {
    throw new Error("harness_patch_failed_missing_createContext");
  }

  proto.createContext = function patchedCreateContext(this: ExtensionRunner) {
    const ctx = originalCreateContext.call(this) as HarnessPatchedContext;

    if (typeof ctx.__runExtensionCommand !== "function") {
      Object.defineProperty(ctx, "__runExtensionCommand", {
        enumerable: false,
        configurable: true,
        writable: false,
        value: async (text: string) => {
          const spaceIndex = text.indexOf(" ");
          const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
          const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1);
          const command = this.getCommand(commandName);
          if (!command) {
            throw new Error(`unknown_extension_command:${commandName}`);
          }
          const commandCtx = this.createCommandContext();
          await command.handler(args, commandCtx);
        },
      });
    }

    return ctx;
  } as typeof proto.createContext;

  proto[HARNESS_PATCH_FLAG] = true;
}

export default function harnessExtension(pi: ExtensionAPI) {
  installHarnessCommandBridgePatch();

  const state: HarnessState = {
    agentRunning: false,
    activeNonHarnessToolCalls: new Set<string>(),
    activeHarnessToolCalls: new Set<string>(),
    lastAgentStartAt: null,
    lastAgentEndAt: null,
    lastActivityAt: Date.now(),
    lastStop: "none",
    pendingAction: null,
    pendingActionRunner: false,
  };

  function markActivity() {
    state.lastActivityAt = Date.now();
  }

  function snapshot(ctx: ExtensionContext) {
    const now = Date.now();
    const pending = ctx.hasPendingMessages();
    const activeNonHarness = state.activeNonHarnessToolCalls.size;
    const activeHarness = state.activeHarnessToolCalls.size;

    const runtimeIdle = ctx.isIdle();
    const effectiveIdle = activeNonHarness === 0 && !pending;
    const stableForMs = Math.max(0, now - state.lastActivityAt);

    return {
      now,
      runtimeIdle,
      effectiveIdle,
      stableForMs,
      stableWindowMs: STABLE_IDLE_WINDOW_MS,
      bootId: HARNESS_BOOT_ID,
      startedAt: HARNESS_STARTED_AT,
      agentRunning: state.agentRunning,
      pendingMessages: pending,
      activeNonHarnessTools: activeNonHarness,
      activeHarnessTools: activeHarness,
      lastAgentStartAt: state.lastAgentStartAt,
      lastAgentEndAt: state.lastAgentEndAt,
      lastActivityAt: state.lastActivityAt,
      lastStop: state.lastStop,
      pendingAction: state.pendingAction,
    };
  }

  async function waitForStableIdle(
    ctx: ExtensionContext,
    timeoutMs: number,
  ): Promise<{ ok: true; stableForMs: number } | { ok: false; error: string; stableForMs: number }> {
    const started = Date.now();

    while (Date.now() - started <= timeoutMs) {
      const current = snapshot(ctx);
      const stableEnough = current.stableForMs >= STABLE_IDLE_WINDOW_MS;

      if (current.effectiveIdle && stableEnough) {
        return { ok: true, stableForMs: current.stableForMs };
      }

      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }

    const end = snapshot(ctx);
    return {
      ok: false,
      error: "timeout_waiting_for_idle",
      stableForMs: end.stableForMs,
    };
  }

  async function waitForCommandIdle(
    ctx: ExtensionCommandContext,
    timeoutMs: number,
  ): Promise<boolean> {
    const waitPromise = ctx.waitForIdle().then(() => true).catch(() => false);
    const timeoutPromise = new Promise<boolean>((resolve) =>
      setTimeout(() => resolve(false), timeoutMs),
    );
    return Promise.race([waitPromise, timeoutPromise]);
  }

  async function runCompact(
    ctx: ExtensionContext,
    timeoutMs: number,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        resolve({ ok: false, error: "timeout_compaction" });
      }, timeoutMs);

      try {
        ctx.compact({
          onComplete: () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({ ok: true });
          },
          onError: () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve({ ok: false, error: "compaction_failed" });
          },
        });
      } catch {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ ok: false, error: "compaction_failed" });
      }
    });
  }

  function notifyError(ctx: ExtensionContext, text: string) {
    if (ctx.hasUI) ctx.ui.notify(text, "error");
  }

  function notifySuccess(ctx: ExtensionContext, text: string) {
    if (ctx.hasUI) ctx.ui.notify(text, "success");
  }

  async function runPendingActionLoop(ctx: HarnessPatchedContext): Promise<void> {
    if (state.pendingActionRunner) return;
    state.pendingActionRunner = true;

    try {
      while (state.pendingAction) {
        const pending = state.pendingAction;
        if (!pending) break;

        if (typeof ctx.__runExtensionCommand !== "function") {
          state.pendingAction = null;
          notifyError(ctx, `harness ${pending.type}: command bridge nicht verfügbar`);
          break;
        }

        const stableIdle = ctx.isIdle() && !ctx.hasPendingMessages();
        if (!stableIdle) {
          await new Promise((resolve) => setTimeout(resolve, POLL_MS));
          continue;
        }

        const commandText =
          pending.type === "reload"
            ? `/harness_reload ${pending.timeoutMs}`
            : `/harness_new ${pending.timeoutMs}`;

        state.pendingAction = null;
        try {
          await ctx.__runExtensionCommand(commandText);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          notifyError(ctx, `harness ${pending.type} fehlgeschlagen: ${message}`);
        }

        break;
      }
    } finally {
      state.pendingActionRunner = false;
    }
  }

  function schedulePendingActionRun(ctx: ExtensionContext) {
    const patchedCtx = ctx as HarnessPatchedContext;
    setTimeout(() => {
      void runPendingActionLoop(patchedCtx);
    }, 0);
  }

  // --- lifecycle state tracking ---
  pi.on("session_start", async (event) => {
    state.lastStop = "none";

    if (
      state.pendingAction &&
      ((state.pendingAction.type === "reload" && event.reason === "reload") ||
        (state.pendingAction.type === "new" && event.reason === "new"))
    ) {
      state.pendingAction = null;
    }

    markActivity();
  });

  pi.on("session_shutdown", async () => {
    state.lastStop = "session_shutdown";
    markActivity();
  });

  pi.on("before_agent_start", async () => {
    markActivity();
  });

  pi.on("agent_start", async () => {
    state.agentRunning = true;
    state.lastAgentStartAt = Date.now();
    markActivity();
  });

  pi.on("agent_end", async (_event, ctx) => {
    state.agentRunning = false;
    state.lastAgentEndAt = Date.now();
    markActivity();

    if (state.pendingAction) {
      schedulePendingActionRun(ctx);
    }
  });

  pi.on("message_start", async () => {
    markActivity();
  });
  pi.on("message_update", async () => {
    markActivity();
  });
  pi.on("message_end", async () => {
    markActivity();
  });

  pi.on("tool_execution_start", async (event) => {
    if (event.toolName === "pi_harness") {
      state.activeHarnessToolCalls.add(event.toolCallId);
    } else {
      state.activeNonHarnessToolCalls.add(event.toolCallId);
    }
    markActivity();
  });

  pi.on("tool_execution_update", async () => {
    markActivity();
  });

  pi.on("tool_execution_end", async (event) => {
    state.activeHarnessToolCalls.delete(event.toolCallId);
    state.activeNonHarnessToolCalls.delete(event.toolCallId);
    markActivity();
  });

  // --- internal command bridge ---
  pi.registerCommand("harness_reload", {
    description: "Reload the current pi runtime.",
    handler: async (args, ctx) => {
      const timeoutMs = Number.parseInt((args || "").trim(), 10);
      const timeout = Number.isFinite(timeoutMs) ? timeoutMs : RELOAD_TIMEOUT_MS;
      const idle = await waitForCommandIdle(ctx, timeout);
      if (!idle) {
        notifyError(ctx, "harness reload abgebrochen: Timeout beim Warten auf idle");
        return;
      }
      notifySuccess(ctx, "harness: reload wird ausgeführt");
      await ctx.reload();
      return;
    },
  });

  pi.registerCommand("harness_new", {
    description: "Start a new pi session and clear the current conversation context.",
    handler: async (args, ctx) => {
      const timeoutMs = Number.parseInt((args || "").trim(), 10);
      const timeout = Number.isFinite(timeoutMs) ? timeoutMs : NEW_TIMEOUT_MS;
      const idle = await waitForCommandIdle(ctx, timeout);
      if (!idle) {
        notifyError(ctx, "harness new abgebrochen: Timeout beim Warten auf idle");
        return;
      }
      const result = await ctx.newSession();
      if (result.cancelled) {
        notifyError(ctx, "harness new abgebrochen (von Extension gecancelt)");
        return;
      }
      // Wichtig: nach erfolgreichem Session-Replacement ist dieses ctx stale.
      // Kein Zugriff mehr auf ctx/ui/session-bound APIs nach ctx.newSession().
      return;
    },
  });

  // --- public tool ---
  pi.registerTool({
    name: "pi_harness",
    label: "PI Harness",
    description: "Inspect and control the current pi session, including reload, new session, and compaction.",
    promptSnippet: "Use this to inspect session state, wait for idle, reload the runtime, start a new session that clears the current conversation context, or trigger compaction.",
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal("status"),
        Type.Literal("wait_idle"),
        Type.Literal("reload"),
        Type.Literal("new"),
        Type.Literal("compact"),
      ]),
      timeoutMs: Type.Optional(Type.Integer({ minimum: 1 })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const action = params.action as HarnessAction;

      if (action === "status") {
        const s = snapshot(ctx);
        const hasPendingAction = Boolean(s.pendingAction);
        const effectiveState = s.effectiveIdle && !hasPendingAction ? "idle" : "busy";

        return {
          content: [{
            type: "text",
            text: `Harness-Status: ${effectiveState} | bootId=${s.bootId} | startedAt=${new Date(s.startedAt).toISOString()}${s.pendingAction ? ` | pending=${s.pendingAction.type}` : ""}`,
          }],
          details: {
            ok: true,
            action,
            state: effectiveState,
            runtimeIdle: s.runtimeIdle,
            stableForMs: s.stableForMs,
            bootId: s.bootId,
            startedAt: s.startedAt,
            pendingAction: s.pendingAction,
            pendingMessages: s.pendingMessages,
            activeNonHarnessTools: s.activeNonHarnessTools,
            activeHarnessTools: s.activeHarnessTools,
            agentRunning: s.agentRunning,
            lastActivityAt: s.lastActivityAt,
            lastAgentStartAt: s.lastAgentStartAt,
            lastAgentEndAt: s.lastAgentEndAt,
            lastStop: s.lastStop,
          },
        };
      }

      if (state.pendingAction) {
        const pendingError = `${state.pendingAction.type}_pending`;
        notifyError(ctx, `harness ${action}: blockiert, ${pendingError}`);
        return {
          content: [{ type: "text", text: `harness ${action} blockiert (${pendingError})` }],
          details: {
            ok: false,
            action,
            error: pendingError,
            pendingAction: state.pendingAction,
          },
          isError: true,
        };
      }

      if (action === "wait_idle") {
        const timeoutMs = params.timeoutMs ?? WAIT_IDLE_TIMEOUT_MS;
        const idle = await waitForStableIdle(ctx, timeoutMs);
        if (!idle.ok) {
          notifyError(ctx, "harness wait_idle: Timeout beim Warten auf stabil idle");
          return {
            content: [{ type: "text", text: "harness wait_idle fehlgeschlagen" }],
            details: {
              ok: false,
              action,
              error: idle.error,
              state: "busy",
              stableForMs: idle.stableForMs,
            },
            isError: true,
          };
        }
        notifySuccess(ctx, "harness wait_idle: stabil idle erreicht");
        return {
          content: [{ type: "text", text: "harness wait_idle erfolgreich" }],
          details: {
            ok: true,
            action,
            state: "idle",
            stableForMs: idle.stableForMs,
          },
        };
      }

      if (action === "reload") {
        const timeoutMs = params.timeoutMs ?? RELOAD_TIMEOUT_MS;
        const idle = await waitForStableIdle(ctx, timeoutMs);
        if (!idle.ok) {
          notifyError(ctx, "harness reload: Timeout beim Warten auf idle");
          return {
            content: [{ type: "text", text: "harness reload fehlgeschlagen" }],
            details: {
              ok: false,
              action,
              error: idle.error,
            },
            isError: true,
          };
        }

        state.pendingAction = {
          type: "reload",
          queuedAt: Date.now(),
          timeoutMs,
        };
        notifySuccess(ctx, "harness reload: direkte Command-Bridge eingeplant");
        ctx.abort();
        return {
          content: [{ type: "text", text: "harness reload eingeplant" }],
          details: {
            ok: true,
            action,
            queued: true,
            terminal: true,
            bridge: "monkeypatch_command_context",
            command: "harness_reload",
            timeoutMs,
            pendingAction: state.pendingAction,
            resumeHint: "Prüfe den Erfolg erst in einem späteren User-Turn.",
          },
        };
      }

      if (action === "new") {
        const timeoutMs = params.timeoutMs ?? NEW_TIMEOUT_MS;
        const idle = await waitForStableIdle(ctx, timeoutMs);
        if (!idle.ok) {
          notifyError(ctx, "harness new: Timeout beim Warten auf idle");
          return {
            content: [{ type: "text", text: "harness new fehlgeschlagen" }],
            details: {
              ok: false,
              action,
              error: idle.error,
            },
            isError: true,
          };
        }

        state.pendingAction = {
          type: "new",
          queuedAt: Date.now(),
          timeoutMs,
        };
        notifySuccess(ctx, "harness new: direkte Command-Bridge eingeplant");
        ctx.abort();
        return {
          content: [{ type: "text", text: "harness new eingeplant" }],
          details: {
            ok: true,
            action,
            queued: true,
            terminal: true,
            bridge: "monkeypatch_command_context",
            command: "harness_new",
            timeoutMs,
            pendingAction: state.pendingAction,
            resumeHint: "Prüfe den Erfolg erst in einem späteren User-Turn.",
          },
        };
      }

      if (action === "compact") {
        const timeoutMs = params.timeoutMs ?? COMPACT_TIMEOUT_MS;
        const result = await runCompact(ctx, timeoutMs);
        if (!result.ok) {
          notifyError(ctx, "harness compact fehlgeschlagen");
          return {
            content: [{ type: "text", text: "harness compact fehlgeschlagen" }],
            details: {
              ok: false,
              action,
              error: result.error,
            },
            isError: true,
          };
        }

        notifySuccess(ctx, "harness compact erfolgreich");
        return {
          content: [{ type: "text", text: "harness compact erfolgreich" }],
          details: {
            ok: true,
            action,
          },
        };
      }

      return {
        content: [{ type: "text", text: "Unbekannte pi_harness action" }],
        details: {
          ok: false,
          action,
          error: "unknown_action",
        },
        isError: true,
      };
    },
  });
}
