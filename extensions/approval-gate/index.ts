/**
 * approval-gate — the harness's single pause-and-ask safety gate (PLAN.md §4.1).
 *
 * Contract: when a command, tool call, or URL request is DENIED, when sudo/root
 * escalation is needed, or when an application is NOT AVAILABLE, the harness
 * pauses and queries the user. It never silently works around the block, retries
 * through another route, or guesses.
 *
 * This extension is the ONE command-safety gate. It delegates destructive-command
 * parsing to cc-safety-net's LIBRARY api (checkCommand) and converts a denial into
 * an ask — which is why cc-safety-net is NOT installed as a separate pi package
 * here: its own pi extension hard-blocks with no ask, which would defeat §4.1.
 *
 * Triggers (each pauses via ctx.ui.confirm in a TUI; all FAIL CLOSED — block with
 * an instructive reason — when there is no UI, e.g. a subagent or headless run):
 *   1. denied      — cc-safety-net checkCommand returns deny
 *   2. sudo        — privilege escalation (sudo/doas/pkexec/su), incl. `sh -c "sudo"`
 *   3. missing-app — a leading binary is not on PATH
 *   4. url         — a URL (in a tool input or a shell command) is not whitelisted
 *
 * Approval is session-scoped: an approved command is remembered for this process
 * only; an approved URL host is remembered via gate.rememberHost. Nothing is
 * persisted, so an approval never outlives the session it was given in.
 *
 * Refusal messages are written to CHANGE behaviour (little-coder lesson): each one
 * states what is refused and why, and forbids re-routing through another
 * interpreter/tool for the same effect — otherwise the model re-issues the call a
 * different way and the user never sees an ask.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  getUrlGateMode,
  extractTargetUrls,
  isFetchCapableCall,
  extractCommandUrls,
  loadWhitelistIfChanged,
  isUrlAllowed,
  isSessionAllowed,
  rememberHost,
  urlRefusalReason,
  isShellTool,
  type WhitelistState,
} from "./gate.ts";
import { detectEscalation, extractBinaries, extractDefinedNames, type Escalation } from "./shell.ts";
import { findMissingApps, missingAppRefusalReason, missingAppUserInstallRefusalReason } from "./missing-app.ts";
import { appendFileSync } from "node:fs";
import { join } from "node:path";

// ── cc-safety-net library (lazy, fail closed) ─────────────────────────────
// Loaded on first use via dynamic import (the shape proven to resolve under pi's
// jiti loader). If it ever fails, the gate FAILS CLOSED (PLAN.md §11 finding 4):
// without the parser we cannot tell a destructive command from a benign one, so
// every shell call is blocked with a fix message. A silent opt-out of the one
// command-safety gate is exactly the failure mode §4.1 exists to prevent — there
// is deliberately no env override. The other triggers (sudo, missing-app, URL)
// keep running for non-shell tools.
type CheckResult = { kind: "allow" } | { kind: "deny"; reason: string; ruleId: string };
type CheckCommand = (input: { command: string; cwd: string }) => CheckResult;
let checkCommand: CheckCommand | null = null;
let ccsnLoadAttempted = false;
let ccsnUnavailable = false;
let loaderOverride: (() => Promise<{ checkCommand: CheckCommand }>) | null = null;

/** Test seam (PLAN.md §11 WP-2): force the loader to fail (or succeed) without
 *  touching node_modules. Passing null restores the real dynamic import and
 *  resets the load state. */
export function setCheckCommandLoaderForTests(loader: (() => Promise<{ checkCommand: CheckCommand }>) | null): void {
  loaderOverride = loader;
  ccsnLoadAttempted = false;
  ccsnUnavailable = false;
  checkCommand = null;
}

/** True when the cc-safety-net parser failed to load (shell calls fail closed
 *  while this is true). Exported for tests/observability. */
export function isCcsnUnavailable(): boolean {
  return ccsnUnavailable;
}

async function getCheckCommand(): Promise<CheckCommand | null> {
  if (!ccsnLoadAttempted) {
    ccsnLoadAttempted = true;
    try {
      const m = loaderOverride
        ? await loaderOverride()
        : ((await import("cc-safety-net/api")) as { checkCommand: CheckCommand });
      if (typeof m?.checkCommand !== "function") throw new Error("cc-safety-net/api exports no checkCommand");
      checkCommand = m.checkCommand;
    } catch (e: any) {
      ccsnUnavailable = true;
      console.error(
        "approval-gate: cc-safety-net unavailable — shell commands will be BLOCKED for this session " +
          "(fail closed): " +
          (e?.message ?? e),
      );
    }
  }
  return checkCommand;
}

// ── session-scoped approvals ──────────────────────────────────────────────
// Exact command strings the user approved this session. Never persisted.
// Bounded (PLAN.md §11 finding 20): a very long session cannot grow this set
// without limit; the oldest approval is evicted (worst case: the user
// re-approves an old command).
const APPROVED_COMMANDS_CAP = 500;
const approvedCommands = new Set<string>();
function rememberApprovedCommand(command: string): void {
  if (approvedCommands.size >= APPROVED_COMMANDS_CAP) {
    const oldest = approvedCommands.values().next().value;
    if (oldest !== undefined) approvedCommands.delete(oldest);
  }
  approvedCommands.add(command);
}
// Tools the user approved for fetch-capable calls this session (a tool whose
// input carries includeContent/fetchContent fetches result pages whose URLs
// never appear in the input — PLAN.md §11 finding 2). Keyed by tool name,
// session-scoped like everything else here.
const fetchCapableApproved = new Set<string>();

// ── decision log (detectability) ─────────────────────────────────────────
// Every trigger event (ask, approval, denial, fail-closed block) is appended as
// one JSON line, so gate behavior and false positives can be mined after the
// fact without the user having to report dialogs. Best effort: a log failure
// must never take the gate down.
let gateLogWarned = false;
function gateLogPath(): string {
  const env = process.env.PI_HARNESS_GATE_LOG?.trim();
  if (env) {
    // Absolute paths only (PLAN.md §11 finding 16): a relative or otherwise
    // attacker-chosen path could redirect the decision log.
    if (env.startsWith("/")) return env;
    if (!gateLogWarned) {
      gateLogWarned = true;
      console.error("approval-gate: PI_HARNESS_GATE_LOG must be an absolute path — using the agent-dir default");
    }
  }
  const agentDir =
    process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME ?? "", ".config", "pi-harness", "agent");
  return join(agentDir, "approval-gate-decisions.log");
}
function logDecision(entry: Record<string, unknown>): void {
  try {
    appendFileSync(gateLogPath(), JSON.stringify({ ts: new Date().toISOString(), ...entry }) + "\n");
  } catch {
    /* best effort */
  }
}

// ── confirm helper (fail closed without a UI) ─────────────────────────────
/** Ask the user. Returns true only when a real UI confirmed; false when denied,
 *  when there is no UI (subagent/headless), or when ctx is stale/throwing. */
async function confirmOrBlock(ctx: any, title: string, message: string): Promise<boolean> {
  try {
    if (!ctx || ctx.hasUI === false) return false;
    if (typeof ctx?.ui?.confirm !== "function") return false;
    return !!(await ctx.ui.confirm(title, message));
  } catch {
    return false; // stale ctx (session replaced/reloaded) or UI error → fail closed
  }
}

// ── select helper (fail closed without a UI) ─────────────────────────────
/** Ask the user to CHOOSE among options via ctx.ui.select — for triggers where
 *  the decision is a real choice between outcomes, not a yes/no (the missing-app
 *  trigger: "work around" vs "user install", 2026-12-18 user feedback). Returns
 *  the chosen option string, or null when there is no UI (subagent/headless),
 *  the dialog was cancelled, or ctx is stale/throwing — the caller fails closed
 *  on null. */
async function selectOrBlock(ctx: any, title: string, options: string[]): Promise<string | null> {
  try {
    if (!ctx || ctx.hasUI === false) return null;
    if (typeof ctx?.ui?.select !== "function") return null;
    const choice = await ctx.ui.select(title, options);
    return choice ?? null;
  } catch {
    return null; // stale ctx or UI error → fail closed
  }
}

let whitelist: WhitelistState | null = null;

export default function (pi: ExtensionAPI) {
  pi.on("tool_call", async (event: any, ctx: any) => {
    const toolName = String(event?.toolName ?? "");
    const input: any = event?.input ?? event?.args;
    const cwd: string = ctx?.cwd ?? event?.cwd ?? process.cwd();

    // ── shell commands: the four triggers that apply to a command ─────────
    if (isShellTool(toolName) && typeof input?.command === "string" && input.command.trim() !== "") {
      const command = input.command;

      // (1) denied — cc-safety-net parses what the command actually does.
      //     Fail closed when the parser is unavailable (finding 4): block every
      //     shell call with a fix message rather than run unchecked.
      const check = await getCheckCommand();
      if (!check) {
        logDecision({ trigger: "denied", tool: toolName, command, ruleId: "ccsn-unavailable", decision: "blocked" });
        return { block: true, reason: ccsnUnavailableRefusalReason(command) };
      }
      let result: CheckResult;
      try {
        result = check({ command, cwd });
      } catch (e: any) {
        // A broken parser must not silently allow: fail closed and say so.
        result = { kind: "deny", reason: `cc-safety-net check failed: ${e?.message ?? e}`, ruleId: "internal" };
      }
      if (result.kind === "deny" && !approvedCommands.has(command)) {
        const ok = await confirmOrBlock(
          ctx,
          `Blocked by cc-safety-net (${result.ruleId})`,
          `This command was flagged as unsafe:\n\n${command}\n\nReason: ${result.reason}\n\nRun it anyway for this session?`,
        );
        logDecision({ trigger: "denied", tool: toolName, command, ruleId: result.ruleId, decision: ok ? "approved" : "denied-or-blocked" });
        if (!ok) return { block: true, reason: deniedRefusalReason(command, result) };
        rememberApprovedCommand(command);
      }

      // (2) sudo / privilege escalation.
      const esc = detectEscalation(command);
      if (esc && !approvedCommands.has(command)) {
        const ok = await confirmOrBlock(
          ctx,
          `Privilege escalation requested (${esc.binary})`,
          `This command needs root, and the harness paused to ask instead of running it:\n\n${command}\n\n` +
            `Run it with sudo/root for this session? (You can also run it yourself — recommended: ` +
            `LOG=$(mktemp); sudo <cmd> 2>&1 | tee "$LOG" so the result can be verified from the log.)`,
        );
        logDecision({ trigger: "sudo", tool: toolName, command, binary: esc.binary, decision: ok ? "approved" : "denied-or-blocked" });
        if (!ok) return { block: true, reason: sudoRefusalReason(esc, command) };
        rememberApprovedCommand(command);
      }

      // (3) missing application. The decision is a real CHOICE between two
      //     outcomes (not a yes/no), so it uses ctx.ui.select: "work around"
      //     (proceed anyway) vs "user install" (block; the user installs it and
      //     retries). 2026-12-18 user feedback: a yes/no dialog whose message
      //     named two options did not make sense.
      //     Names the command itself defines as functions/aliases are resolvable
      //     at runtime and are excluded (2026-12-18 user report: a function
      //     defined + called in the same command had its call flagged).
      const defined = extractDefinedNames(command);
      const candidates = extractBinaries(command).filter((b) => !defined.has(b));
      const missing = findMissingApps(candidates, process.env.PATH ?? "", cwd);
      if (missing.length > 0 && !approvedCommands.has(command)) {
        const names = missing.map((m) => m.binary).join(", ");
        const workAround = `Work around — proceed anyway (it will likely fail)`;
        const userInstall = `Stop — I'll install ${names} myself, then retry`;
        const title =
          `Missing application: ${names}\n\n${command}\n\n` +
          `This command needs an application that is not installed. What should happen?`;
        const choice = await selectOrBlock(ctx, title, [workAround, userInstall]);
        if (choice === workAround) {
          logDecision({ trigger: "missing-app", tool: toolName, command, missing: names, decision: "approved-work-around" });
          rememberApprovedCommand(command);
        } else if (choice === userInstall) {
          logDecision({ trigger: "missing-app", tool: toolName, command, missing: names, decision: "user-install" });
          return { block: true, reason: missingAppUserInstallRefusalReason(names, command) };
        } else {
          // cancelled, or no UI to ask in → fail closed
          logDecision({ trigger: "missing-app", tool: toolName, command, missing: names, decision: "denied-or-blocked" });
          return { block: true, reason: missingAppRefusalReason(names, command) };
        }
      }

      // (4) URLs named inside the command.
      const urlBlock = await gateUrls(extractCommandUrls(command), toolName, command, ctx, cwd);
      if (urlBlock) return urlBlock;

      return; // shell command cleared every gate
    }

    // ── URL-bearing tool calls (fetch_content, agent_browser, any input.url/urls) ──
    const direct = extractTargetUrls(input);
    if (direct.length > 0) {
      const block = await gateUrls(direct, toolName, undefined, ctx, cwd);
      if (block) return block;
    }

    // ── fetch-capable flags: the tool will fetch pages whose URLs never appear
    // in its input (web_search includeContent, source_check fetchContent). Ask
    // once per session per tool; approval is session-scoped.
    if (isFetchCapableCall(input) && !fetchCapableApproved.has(toolName)) {
      const ok = await confirmOrBlock(
        ctx,
        `Fetch-capable call: ${toolName}`,
        `${toolName} was called with a fetch-content flag (includeContent/fetchContent), so it will ` +
          `fetch result pages whose URLs are not visible to the URL allowlist.\n\n` +
          `Allow ${toolName} to fetch result pages for this session?`,
      );
      logDecision({ trigger: "fetch-capable", tool: toolName, decision: ok ? "approved" : "denied-or-blocked" });
      if (!ok) return { block: true, reason: fetchCapableRefusalReason(toolName) };
      fetchCapableApproved.add(toolName);
    }

    return;
  });
}

/** Gate a list of URLs. Returns a block result, or undefined when all are allowed
 *  (whitelisted, session-approved, or the gate is off). */
async function gateUrls(
  urls: string[],
  toolName: string,
  shellCommand: string | undefined,
  ctx: any,
  _cwd: string,
): Promise<{ block: true; reason: string } | undefined> {
  const mode = getUrlGateMode();
  if (mode === "off" || urls.length === 0) return;

  const state = loadWhitelistIfChanged(whitelist);
  if (state.loadError) {
    try {
      ctx?.ui?.notify?.(`approval-gate: ${state.loadError}`, "warning");
    } catch {
      /* stale ctx — the fail-closed path below still applies */
    }
  }
  whitelist = state;

  for (const url of urls) {
    if (isUrlAllowed(url, state.patterns) || isSessionAllowed(url)) continue;

    const noUI = !ctx || ctx.hasUI === false || typeof ctx?.ui?.confirm !== "function";
    if (mode === "block" || noUI) {
      logDecision({ trigger: "url", tool: toolName, url, mode: mode === "block" ? "block" : "no-ui", decision: "blocked" });
      return { block: true, reason: urlRefusalReason(url, toolName, mode === "block" ? "block" : "no-ui") };
    }

    const shown = shellCommand ? `${toolName} command:\n${shellCommand}\n` : `${toolName}: ${url}\n`;
    const confirmed = await confirmOrBlock(
      ctx,
      `URL not on the allowlist`,
      `${shown}\nHost: ${safeHost(url)}\n\nAllow access to ${safeHost(url)}? ` +
        `(approved hosts stay allowed for this session; add them permanently to ${state.path})`,
    );
    logDecision({ trigger: "url", tool: toolName, url, mode: "ask", decision: confirmed ? "approved" : "denied-or-blocked" });
    if (!confirmed) return { block: true, reason: urlRefusalReason(url, toolName, "ask") };
    rememberHost(url);
  }
  return;
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    // Sanitize control characters before the slice (PLAN.md §11 finding 17):
    // the fallback lands in a dialog message, and terminal escapes in it are
    // not acceptable.
    return url.replace(/[\x00-\x1f\x7f]/g, "?").slice(0, 80);
  }
}

// ── refusal messages (must change behaviour, not just say no) ─────────────

function deniedRefusalReason(command: string, result: { reason: string; ruleId: string }): string {
  return (
    `approval-policy (§4.1 denied): this command was refused by the safety net (rule: ${result.ruleId}).\n` +
    `Command: ${command}\n` +
    `Reason: ${result.reason}\n\n` +
    `Do NOT retry it, and do NOT reach for another interpreter (python3 -c, node -e, env bash -c, find -exec) ` +
    `or another tool to get the same effect — that defeats a limit the user set on purpose and wastes your ` +
    `budget. Tell the user exactly what was refused and why, then continue with the rest of the task.`
  );
}

function sudoRefusalReason(esc: Escalation, command: string): string {
  const via = esc.viaInlineCode ? ` (hidden inside an interpreter's inline-code flag)` : "";
  return (
    `approval-policy (§4.1 sudo): this command needs root${via}, and the harness paused to ask the user instead ` +
    `of running it: ${command}\n` +
    `Do NOT retry without root, and do NOT reach for another interpreter, wrapper, or tool to get the same ` +
    `effect — that defeats a limit the user set on purpose. Tell the user the command was refused pending their ` +
    `approval, hand them the exact command to run themselves (recommended: LOG=$(mktemp); sudo <cmd> 2>&1 | tee ` +
    `"$LOG" so the result can be verified from the log), then continue with the rest of the task.`
  );
}

function fetchCapableRefusalReason(toolName: string): string {
  return (
    `approval-policy (§4.1 fetch-capable): ${toolName} was called with a fetch-content flag ` +
    `(includeContent/fetchContent), and the user declined to let it fetch result pages.\n` +
    `Do NOT re-issue the same call with the flag set, and do NOT reach for another tool to fetch the same ` +
    `pages — that defeats a limit the user set on purpose and wastes your budget. Retry WITHOUT the flag ` +
    `(search results only), or tell the user the fetch was declined and that they can approve it.`
  );
}

function ccsnUnavailableRefusalReason(command: string): string {
  return (
    `approval-policy (§4.1 denied): the safety-net parser (cc-safety-net) failed to load, so this harness ` +
    `cannot check whether a command is destructive — every shell command is blocked for this session ` +
    `(fail closed).\n` +
    `Command: ${command}\n\n` +
    `Fix: run \`npm install\` in the repo root and restart the session. Do NOT work around this by running ` +
    `the command through another interpreter or tool — the block is about the missing safety net, not about ` +
    `this command.`
  );
}
