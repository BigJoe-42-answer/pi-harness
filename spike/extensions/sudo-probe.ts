/**
 * Spike probe for the pi-harness §4.1 approval policy.
 *
 * Any shell command that would escalate privileges (sudo/doas/pkexec/su)
 * must pause and query the user — and fail closed when there is no UI
 * (headless), the same posture little-coder's url-gate takes. This is the
 * minimal proof-of-hookpoint for the Phase-1 `approval-gate`; the production
 * version adds denied-call and missing-app detection plus session-scoped
 * approvals.
 *
 * Interception shape mirrors little-coder's permission-gate (pi 1.x):
 *   pi.on("tool_call", async (event, ctx) => ({ block: true, reason }))
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Privilege escalation at the start of a command or a pipeline/chain segment.
const ESCALATION_RE = /(^|&&|\|\||;|\|)\s*(sudo|doas|pkexec|su)\b/;

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event: any, ctx: any) => {
    const input = event?.input ?? event?.args;
    const cmd = input?.command;
    if (typeof cmd !== "string" || !ESCALATION_RE.test(cmd)) return;

    // §4.1: pause and ask. ctx.ui.confirm IS the pause in TUI mode; a
    // headless session has no UI, so we fail closed instead of guessing.
    let approved = false;
    try {
      if (typeof ctx?.ui?.confirm === "function") {
        approved = await ctx.ui.confirm(
          `Privilege escalation requested:\n\n${cmd}`,
          "Run this command with sudo/root?",
        );
      }
    } catch {
      approved = false;
    }
    if (approved) return;

    return {
      block: true,
      reason:
        `approval-policy (§4.1): this command needs root, and the harness paused to ask the user ` +
        `instead of running it. Do NOT retry without root, and do NOT reach for another interpreter, ` +
        `wrapper, or tool to get the same effect — that defeats a limit the user set on purpose. ` +
        `Tell the user the command was refused pending their approval, hand them the exact command to ` +
        `run themselves (recommended: LOG=$(mktemp); sudo <cmd> 2>&1 | tee "$LOG" so the result can be ` +
        `verified from the log), then continue with the rest of the task.`,
    };
  });
}
