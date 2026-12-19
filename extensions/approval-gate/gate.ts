// Pure logic for the approval-gate's URL allowlist. Ported from little-coder's
// url-gate (gate.ts) so the design lessons survive the move to pi; kept free of
// pi/ctx so it is unit-testable and importable by anything that needs to judge
// a URL (the tool_call hook, a future browser request-level gate).
//
// Differences from the little-coder original, and why:
//   - Config home is `pi-harness`, not `little-coder` (one file, one location).
//   - Env overrides are PI_HARNESS_* (PI_HARNESS_URL_WHITELIST,
//     PI_HARNESS_URL_GATE, PI_HARNESS_URL_GATE_BROWSER).
//   - No `websearch` endpoint resolution: little-coder resolved the search
//     provider's dialed endpoint through its own extra-tools/search.ts. The
//     harness delegates search to pi-web-access, whose endpoint lives in
//     web-search.json; gating that endpoint is a known, stated gap (see the
//     header of index.ts) rather than a hidden one. What IS gated here is every
//     URL a tool names in its input and every URL inside a shell command.
//
// Whitelist file, exactly one: ${XDG_CONFIG_HOME:-~/.config}/pi-harness/
//   url-whitelist.json  (or PI_HARNESS_URL_WHITELIST=/path/to/file.json)
// Pattern forms (case-insensitive host, path is exact/prefix):
//   "example.com"        host only, any path        -> every scheme's URL on that exact host
//   "*.example.com"      apex + any subdomain
//   "example.com/docs"   host + path prefix
//   "https://x.com/a"    full URL: scheme must match, host+path as prefix rule
// Non-matching URLs are not silently blocked: the gate asks the user (or, with
// no UI / in `block` mode, fails closed).

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Tools whose input carries a directly-requested URL. Kept as a hint set; the
 *  hook ALSO gates any tool that names a `url` string so the gate cannot be
 *  dodged by tool-name drift (the little-coder browser-fallback lesson). */
export const URL_TOOLS: ReadonlySet<string> = new Set([
  "fetch_content",
  "source_check",
  "get_search_content",
  "agent_browser",
  "browser_navigate",
  "navigate",
  "webfetch",
]);

/** True when a value is a local filesystem path rather than a URL. `fetch_content`
 *  on a local file/video is legitimate and the allowlist is an http(s) destination
 *  gate, so local paths are exempt (PLAN.md §11 finding 11). Non-http SCHEMES
 *  (`file:`, `data:`, `javascript:`) are NOT local paths and stay gated. */
export function isLocalPath(value: string): boolean {
  if (value.startsWith("/") || value.startsWith("./") || value.startsWith("../") || value.startsWith("~/")) return true;
  return /^[A-Za-z]:[\\/]/.test(value); // Windows drive path
}

/** Every URL a tool input names: `input.url` (string) AND `input.urls` (array of
 *  strings, e.g. fetch_content) — PLAN.md §11 finding 1: gating only `input.url`
 *  let a model fetch an unlisted host through the `urls` array. Local filesystem
 *  paths are exempt (isLocalPath); everything else — including non-http schemes —
 *  is captured so the gate can judge it. Over-capturing costs the user one prompt
 *  they can wave through; missing a fetcher costs the whole policy. */
export function extractTargetUrls(input: any): string[] {
  const out: string[] = [];
  const push = (v: unknown): void => {
    if (typeof v !== "string") return;
    const t = v.trim();
    if (t === "" || isLocalPath(t)) return;
    if (!out.includes(t)) out.push(t);
  };
  push(input?.url);
  if (Array.isArray(input?.urls)) for (const u of input.urls) push(u);
  return out;
}

/** Flags that make a tool fetch pages whose URLs never appear in its input
 *  (pi-web-access `web_search` `includeContent`, `source_check` `fetchContent`).
 *  Tool-agnostic on purpose — any tool with one of these flags set to true is
 *  treated as fetch-capable, so the gate cannot be dodged by tool-name drift
 *  (PLAN.md §11 finding 2). The hook asks once per session per tool. */
const FETCH_CAPABLE_FLAGS = ["includeContent", "fetchContent"] as const;

export function isFetchCapableCall(input: any): boolean {
  return FETCH_CAPABLE_FLAGS.some((f) => input?.[f] === true);
}

/** Every http(s) URL named anywhere in a shell command.
 *
 *  Why this exists: a URL allowlist whose whole job is that URL is a joke if
 *  `curl https://off-list.example` walks straight past it as "just a command".
 *  So the gate scans ANY command for URLs (rather than keeping a binary list of
 *  "fetch-capable" tools, which is long, endlessly incomplete, and every miss is
 *  a bypass). Echoing a URL costs the user one prompt; missing a fetcher costs
 *  the policy.
 *
 *  What it still cannot see, stated plainly: a script that makes its own HTTP
 *  calls (`python3 crawler.py`), package-manager traffic whose URL the model
 *  never typed, and a fetcher's own redirect hops (`curl -L`). Those need a
 *  network-layer boundary (proxy/firewall), not a tool-layer one. */
export function extractCommandUrls(command: string): string[] {
  const out: string[] = [];
  // `&` stays INSIDE the character class: `?a=1&b=2` is the common case, and a
  // glued-on background operator (`curl url&`) still yields the right host, so
  // over-capturing one char in the path costs nothing while excluding `&` cuts
  // real URLs in half. `$`, `{`, `}` are captured too (PLAN.md §11 finding 18):
  // a URL containing a shell expansion (`https://x/${p}`) normalizes to a
  // non-matching host and simply asks — fail-closed, the correct outcome for an
  // expansion the whitelist cannot judge. Structural shell chars (`|`, `;`,
  // spaces, quotes, redirections) do end a URL.
  for (const m of command.matchAll(/https?:\/\/[^\s'"`|;<>()\\[\]]+/g)) {
    const cleaned = m[0].replace(/[\\]*[.,;:!?'")\]]+$/, "");
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
  }
  return out;
}

/** Canonical form used for both the pattern's host part and the live URL.
 *  Returns null for anything that is not a plain http(s) URL — file:, data:,
 *  javascript:, scheme-less junk all funnel into a single refusal upstream. */
export function normalizeUrl(raw: string): { host: string; path: string; scheme: string } | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  let host = u.hostname.toLowerCase();
  if (u.port && !((u.protocol === "http:" && u.port === "80") || (u.protocol === "https:" && u.port === "443"))) {
    host = `${host}:${u.port}`;
  }
  let path = decodeURIComponentSafe(u.pathname);
  if (path === "" || path === "/") path = "/";
  return { host, path, scheme: u.protocol.slice(0, -1) };
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** Match one normalized URL against one pattern. */
export function matchPattern(url: { host: string; path: string; scheme: string }, patternRaw: string): boolean {
  const pattern = patternRaw.trim().toLowerCase();
  if (!pattern || pattern.startsWith("#")) return false;

  let wantScheme: string | null = null;
  let rest = pattern;
  const schemeMatch = /^(https?):\/\//.exec(pattern);
  if (schemeMatch) {
    wantScheme = schemeMatch[1];
    rest = pattern.slice(schemeMatch[0].length);
  }
  if (wantScheme && wantScheme !== url.scheme) return false;

  const slash = rest.indexOf("/");
  const hostPat = (slash === -1 ? rest : rest.slice(0, slash)).replace(/\/+$/, "");
  const pathPat = slash === -1 ? "" : rest.slice(slash);

  if (!hostPat) return false;

  let hostOk: boolean;
  if (hostPat.startsWith("*.")) {
    const base = hostPat.slice(2);
    hostOk = url.host === base || url.host.endsWith(`.${base}`);
  } else {
    hostOk = url.host === hostPat;
  }
  if (!hostOk) return false;

  if (!pathPat || pathPat === "/") return true;
  // Path prefix rule, anchored on path segments: "/docs" admits "/docs" and
  // "/docs/x" but not "/docsy".
  if (url.path === pathPat) return true;
  if (pathPat.endsWith("/")) return url.path.startsWith(pathPat);
  return url.path.startsWith(`${pathPat}/`);
}

export function isUrlAllowed(rawUrl: string, patterns: readonly string[]): boolean {
  const norm = normalizeUrl(rawUrl);
  if (!norm) return false;
  return patterns.some((p) => matchPattern(norm, p));
}

// ── whitelist file loading (parse once, hot-reload on mtime change) ───────

/** ONE file, ONE location. `$PI_HARNESS_URL_WHITELIST` if set, otherwise
 *  `${XDG_CONFIG_HOME:-~/.config}/pi-harness/url-whitelist.json`.
 *
 *  Deliberately NOT cwd-relative (the cwd is wherever the agent started, so a
 *  cwd lookup quietly means "no whitelist here") and NOT a search path (multiple
 *  candidates can disagree with no visible answer). If the file is absent the
 *  gate fails CLOSED (empty list -> every URL asks) and loadError names the path
 *  to create. */
export function whitelistPath(): string {
  const env = process.env.PI_HARNESS_URL_WHITELIST?.trim();
  if (env) return env;
  const cfgHome = process.env.XDG_CONFIG_HOME?.trim() || join(process.env.HOME || homedir(), ".config");
  return join(cfgHome, "pi-harness", "url-whitelist.json");
}

export function parseWhitelist(text: string): string[] {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return [];
  }
  // Accept both { allowed: [...] } and a bare [...] for hand-editing ease.
  const list = Array.isArray(doc) ? doc : (doc as any)?.allowed;
  if (!Array.isArray(list)) return [];
  return list
    .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
    .map((s) => s.trim());
}

export interface WhitelistState {
  path: string;
  patterns: string[];
  /** Human-readable load problem, surfaced to the user rather than crashing. */
  loadError: string | null;
  /** File mtime at parse time, so the next check has something to compare
   *  AGAINST (comparing the same path twice is always equal — the bug this
   *  field's shape exists to avoid). -1 when the file does not exist. */
  mtimeMs: number;
}

export function loadWhitelist(path: string): WhitelistState {
  let mtimeMs = -1;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    return { path, patterns: [], loadError: `whitelist file not found: ${path}`, mtimeMs: -1 };
  }
  try {
    const patterns = parseWhitelist(readFileSync(path, "utf8"));
    return { path, patterns, loadError: null, mtimeMs };
  } catch (e: any) {
    return { path, patterns: [], loadError: `whitelist unreadable (${e?.message ?? e})`, mtimeMs };
  }
}

export function loadWhitelistIfChanged(current: WhitelistState | null): WhitelistState {
  const path = whitelistPath();
  if (current && current.path === path && current.loadError === null) {
    try {
      if (statSync(path).mtimeMs === current.mtimeMs) return current;
    } catch {
      // fall through to a reload, which will set loadError
    }
  }
  return loadWhitelist(path);
}

/** The gate's cached view of the whitelist for callers that are not the
 *  tool_call hook (a browser request listener, say). Same ONE file and same
 *  mtime-based hot-reload, so a mid-session edit reaches every consumer at the
 *  same moment. Returns [] (fail closed) when missing/unreadable. */
let cachedState: WhitelistState | null = null;

export function currentWhitelistState(): WhitelistState {
  cachedState = loadWhitelistIfChanged(cachedState);
  return cachedState;
}

export function currentWhitelistPatterns(): string[] {
  return currentWhitelistState().patterns;
}

export type UrlGateMode = "ask" | "block" | "off";

/** Why an unlisted URL is being refused without a prompt. Distinct from the
 *  mode because the two need different sentences: a `block` session was
 *  configured that way; a no-UI session (subagent, RPC/headless) could not ask
 *  at all — and blaming the env var for the latter sends the model hunting for a
 *  setting the user never set. */
export type RefusalCause = "ask" | "block" | "no-ui";

export function getUrlGateMode(): UrlGateMode {
  const v = process.env.PI_HARNESS_URL_GATE;
  if (v === "off" || v === "block") return v;
  return "ask";
}

// ── browser request gating ──────────────────────────────────────────────
// The tool_call hook can only judge a URL the model NAMED. Inside a browser most
// destinations are never named (a click, a JS/meta redirect, a form submit, a
// back-navigation). The decision lives HERE so hook, any redirect-hop re-check,
// and a browser request listener agree through one module.
//
// PI_HARNESS_URL_GATE_BROWSER:
//   main-frame (default) — gate navigations into a frame, let subresources through.
//   all                  — also gate subresources (kills trackers AND the CSS/XHR
//                          a real site needs; choose it on purpose).
//   off                  — no request-level gating; only named-URL checks apply.

export type BrowserGateMode = "main-frame" | "all" | "off";

export function getBrowserGateMode(): BrowserGateMode {
  // PI_HARNESS_URL_GATE=off turns the whole gate off, browser included.
  if (getUrlGateMode() === "off") return "off";
  const v = process.env.PI_HARNESS_URL_GATE_BROWSER;
  if (v === "off" || v === "all") return v;
  return "main-frame";
}

export function browserRequestAllowed(
  mode: BrowserGateMode,
  url: string,
  isNavigation: boolean,
  patterns: readonly string[],
): boolean {
  if (mode === "off") return true;
  if (mode === "main-frame" && !isNavigation) return true;
  return isUrlAllowed(url, patterns) || isSessionAllowed(url);
}

// ── session-allowed hosts ("yes, allow it" answers from the user) ───────
// Module-level: lives for the agent process, never persisted, so an approval
// never silently outlives the session it was given in.

const sessionAllowedHosts = new Set<string>();

export function rememberHost(rawUrl: string): void {
  const norm = normalizeUrl(rawUrl);
  if (norm) sessionAllowedHosts.add(norm.host);
}

export function isSessionAllowed(rawUrl: string): boolean {
  const norm = normalizeUrl(rawUrl);
  return !!norm && sessionAllowedHosts.has(norm.host);
}

export function clearSessionAllowed(): void {
  sessionAllowedHosts.clear();
}

/** Hosts the user approved this session — for display/audit only. */
export function sessionAllowedHostList(): string[] {
  return [...sessionAllowedHosts];
}

/** Refusal text for a URL the user denied, or that could not be asked about. */
export function urlRefusalReason(url: string, toolName: string, cause: RefusalCause): string {
  // Under an accept-all shell posture the model has been told the shell is free.
  // A refusal on a SHELL command therefore reads as a contradiction unless the
  // message states the split — the command is allowed, the URL inside it is what
  // is gated — or it re-runs the same fetch with wget/aria2c/git, which is
  // exactly the hunt this text exists to stop.
  const shellSplit = isShellTool(toolName)
    ? `\nThis is NOT the shell command being refused: this deployment allows shell commands freely. The URL inside it is the thing the user asked to control, so swap the host or ask them to add it — do not re-run the same fetch with wget, curl, git, aria2c or a script.\n`
    : "\n";
  return (
    `url allowlist: "${url}" is not in the user's URL whitelist (${toolName} refused).` +
    shellSplit +
    `Do NOT retry the same page through another tool, another host mirror, or a cached copy — ` +
    `that defeats a limit the user set on purpose and wastes your budget.\n` +
    `Pick a source that IS whitelisted, or tell the user this URL was declined and that they can add the host ` +
    `to url-whitelist.json. Then continue with the rest of the task.` +
    (cause === "block"
      ? `\nThis session runs with PI_HARNESS_URL_GATE=block, so non-whitelisted URLs are refused without asking.`
      : cause === "no-ui"
        ? `\nNothing was refused because of a setting: this session has no interface to ask the user in (a subagent, or an RPC/headless run), so the prompt could not be shown and the URL was refused instead. Only adding the host to url-whitelist.json changes that.`
        : "")
  );
}

/** Shell-executing tool names (shared with the hook's shell branch).
 *  Every tool whose input carries a `command` that a shell will execute must be
 *  listed here, or the model can route sudo/denied/missing-app/URL commands
 *  around the gate by picking another shell tool (§4.1: alternate interpreters
 *  for the same effect are the same denial). interactive_shell and bg_run were
 *  missing until the 2026-12-18 TUI human test caught a sudo re-route through
 *  interactive_shell running ungated. */
const SHELL_TOOL_NAMES = new Set([
  "bash",
  "Bash",
  "powershell",
  "ShellSession",
  "ShellStart",
  "interactive_shell",
  "bg_run",
]);
export function isShellTool(toolName: string): boolean {
  return SHELL_TOOL_NAMES.has(toolName);
}
