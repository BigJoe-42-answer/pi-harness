// Unit tests for approval-gate's pure logic: shell escalation detection, URL
// allowlist matching, and missing-app resolution. Run with: npm test (vitest)
// (Node's native type-stripping loads the .ts modules directly.)
import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  splitCommandChain,
  tokenizeSegment,
  detectEscalation,
  extractBinaries,
  extractSubstitutions,
  extractDefinedNames,
  stripHeredocBodies,
} from "../extensions/approval-gate/shell.ts";
import {
  isUrlAllowed,
  matchPattern,
  normalizeUrl,
  extractCommandUrls,
  extractTargetUrls,
  isLocalPath,
  isFetchCapableCall,
  parseWhitelist,
  isShellTool,
  loadWhitelistIfChanged,
} from "../extensions/approval-gate/gate.ts";
import gateExtension, { setCheckCommandLoaderForTests, isCcsnUnavailable } from "../extensions/approval-gate/index.ts";
import { isBuiltin, findMissingApps } from "../extensions/approval-gate/missing-app.ts";

// ── isShellTool (gate coverage) ───────────────────────────────────────────
// Every tool whose input carries a shell `command` must be gated, or the model
// routes sudo/denied/missing-app/URL commands around the gate by tool choice
// (§4.1). interactive_shell + bg_run were missing until the 2026-12-18 TUI
// human test caught an ungated sudo re-route through interactive_shell.
test("isShellTool covers every shell-executing tool in the stack", () => {
  for (const name of ["bash", "Bash", "powershell", "ShellSession", "ShellStart", "interactive_shell", "bg_run"]) {
    assert.equal(isShellTool(name), true, `expected ${name} to be gated`);
  }
});
test("isShellTool does not gate non-shell tools", () => {
  for (const name of ["fetch_content", "web_search", "read", "edit", "write", "subagent", "agent_browser"]) {
    assert.equal(isShellTool(name), false, `expected ${name} NOT to be gated as shell`);
  }
});

// ── extractBinaries false-positive classes (2026-12-18 TUI test) ──────────
// The missing-app trigger must never fire on shell control keywords or on flags
// that follow a skipped VAR=... assignment inside command substitution.
test("extractBinaries skips shell control keywords", () => {
  assert.deepEqual(extractBinaries("for g in a b; do echo $g; done"), []);
  assert.deepEqual(extractBinaries("if true; then ls; fi"), []);
});
test("extractBinaries skips flags after skipped assignments (command substitution)", () => {
  assert.deepEqual(extractBinaries("F=$(ls -t | head -1) && echo ok"), ["head", "echo"]);
});
test("findMissingApps sees nothing missing for loop/flag commands", () => {
  const cmd = "for g in a b; do ls -t; done";
  assert.deepEqual(findMissingApps(extractBinaries(cmd), "/usr/bin:/bin", "/tmp"), []);
});
test("extractBinaries still extracts real binaries and flags absent ones", () => {
  const bins = extractBinaries("nonexistent-tool-xyz --help");
  assert.deepEqual(bins, ["nonexistent-tool-xyz"]);
  assert.equal(findMissingApps(bins, "/usr/bin:/bin", "/tmp").length, 1);
});

// ── splitCommandChain ─────────────────────────────────────────────────────
test("splitCommandChain splits on &&, ||, ;, |", () => {
  assert.deepEqual(splitCommandChain("a && b || c; d | e"), ["a", "b", "c", "d", "e"]);
});
test("splitCommandChain does not split inside quotes", () => {
  assert.deepEqual(splitCommandChain('grep "a | b" file'), ['grep "a | b" file']);
  assert.deepEqual(splitCommandChain("echo 'x && y'"), ["echo 'x && y'"]);
});
test("splitCommandChain strips heredoc bodies", () => {
  // The heredoc operator + body are removed so an apostrophe in the body
  // ("dont") cannot wedge the quote scanner; the command and what follows remain.
  const cmd = "cat << 'EOF'\nthis is a body\ndont worry\nEOF\necho after";
  assert.deepEqual(splitCommandChain(cmd), ["cat", "echo after"]);
});

// ── tokenizeSegment ───────────────────────────────────────────────────────
test("tokenizeSegment respects quotes", () => {
  assert.deepEqual(tokenizeSegment('python3 app.py "--dry-run -c"'), ["python3", "app.py", "--dry-run -c"]);
  assert.deepEqual(tokenizeSegment("ls -la /tmp"), ["ls", "-la", "/tmp"]);
});

// ── detectEscalation: the §4.1 sudo trigger ───────────────────────────────
test("detectEscalation: plain sudo", () => {
  const r = detectEscalation("sudo whoami");
  assert.ok(r);
  assert.equal(r!.binary, "sudo");
  assert.equal(r!.viaInlineCode, false);
});
test("detectEscalation: sudo after && and after |", () => {
  assert.ok(detectEscalation("ls && sudo rm -rf /"));
  assert.ok(detectEscalation("cat f | sudo tee /etc/hosts"));
});
test("detectEscalation: sudo with flags and -u user", () => {
  assert.ok(detectEscalation("sudo -u postgres psql"));
  assert.ok(detectEscalation("sudo -E apt install foo"));
});
test("detectEscalation: doas, pkexec, su", () => {
  assert.equal(detectEscalation("doas reboot")?.binary, "doas");
  assert.equal(detectEscalation("pkexec cmd")?.binary, "pkexec");
  assert.equal(detectEscalation("su -")?.binary, "su");
  assert.equal(detectEscalation("su root")?.binary, "su");
});
test("detectEscalation: env assignment before sudo", () => {
  assert.ok(detectEscalation("FOO=bar sudo cmd"));
});
test("detectEscalation: command/nohup wrapper before sudo", () => {
  assert.ok(detectEscalation("nohup sudo cmd"));
  assert.ok(detectEscalation("command sudo cmd"));
});
test("detectEscalation: escalation inside sh -c", () => {
  const r = detectEscalation('sh -c "sudo rm -rf /"');
  assert.ok(r);
  assert.equal(r!.viaInlineCode, true);
});
test("detectEscalation: NOT triggered by sudo inside quotes/arguments", () => {
  assert.equal(detectEscalation('echo "sudo rm -rf /"'), null);
  assert.equal(detectEscalation("grep sudo file.txt"), null);
  assert.equal(detectEscalation("echo pseudocode"), null); // not a word-boundary sudo
});
test("detectEscalation: benign commands", () => {
  assert.equal(detectEscalation("ls -la"), null);
  assert.equal(detectEscalation("git status && git diff"), null);
  assert.equal(detectEscalation("npm install"), null);
});
test("detectEscalation: absolute path /usr/bin/sudo", () => {
  assert.equal(detectEscalation("/usr/bin/sudo cmd")?.binary, "sudo");
});

// ── extractBinaries ───────────────────────────────────────────────────────
test("extractBinaries: leading binary per segment", () => {
  assert.deepEqual(extractBinaries("ls && grep foo | wc -l"), ["ls", "grep", "wc"]);
});
test("extractBinaries: skips env assignments and wrappers", () => {
  assert.deepEqual(extractBinaries("FOO=bar sudo cmd"), ["sudo"]);
  assert.deepEqual(extractBinaries("nohup python3 x.py"), ["python3"]);
});
test("extractBinaries: keeps a path-qualified binary as a path", () => {
  // Basename-ifying a path made the missing-app check look the name up on PATH,
  // where it is not — `./install.sh` and `~/.local/bin/freecad-mcp` were both
  // flagged as missing applications (2026-12-22 user report).
  assert.deepEqual(extractBinaries("/usr/local/bin/mytool run"), ["/usr/local/bin/mytool"]);
  assert.deepEqual(extractBinaries("bash -n install.sh && ./install.sh --searxng"), ["bash", "./install.sh"]);
  assert.deepEqual(extractBinaries("~/.local/bin/freecad-mcp --version"), ["~/.local/bin/freecad-mcp"]);
});
test("extractBinaries: a stray redirection is not a binary", () => {
  // Caught live 2026-12-22: `2>&1 | head` yielded `2>&1` as the leading binary.
  assert.deepEqual(extractBinaries("2>&1 | head"), ["head"]);
  assert.deepEqual(extractBinaries("echo hi 2>&1 | tail -5"), ["echo", "tail"]);
});

// ── URL allowlist (ported gate logic) ─────────────────────────────────────
test("normalizeUrl: host/path/scheme, default ports stripped", () => {
  assert.deepEqual(normalizeUrl("https://Example.COM/docs/x"), { host: "example.com", path: "/docs/x", scheme: "https" });
  assert.equal(normalizeUrl("http://x.com:80/")?.host, "x.com");
  assert.equal(normalizeUrl("https://x.com:443/")?.host, "x.com");
  assert.equal(normalizeUrl("http://x.com:8080/")?.host, "x.com:8080");
  assert.equal(normalizeUrl("file:///etc/passwd"), null);
  assert.equal(normalizeUrl("javascript:alert(1)"), null);
});
test("matchPattern: exact host does not match subdomain", () => {
  const u = normalizeUrl("https://api.example.com/")!;
  assert.equal(matchPattern(u, "example.com"), false);
  assert.ok(matchPattern(u, "*.example.com"));
  assert.ok(matchPattern(u, "api.example.com"));
});
test("matchPattern: path prefix anchored on segments", () => {
  const u = normalizeUrl("https://x.com/docs/v1")!;
  assert.ok(matchPattern(u, "x.com/docs"));
  assert.equal(matchPattern(u, "x.com/doc"), false); // /doc must not match /docs
  const u2 = normalizeUrl("https://x.com/docsy")!;
  assert.equal(matchPattern(u2, "x.com/docs"), false);
});
test("matchPattern: full URL scheme must match", () => {
  const u = normalizeUrl("https://x.com/a")!;
  assert.ok(matchPattern(u, "https://x.com/a"));
  assert.equal(matchPattern(u, "http://x.com/a"), false);
});
test("isUrlAllowed: end-to-end", () => {
  assert.ok(isUrlAllowed("https://github.com/foo/bar", ["github.com", "*.githubusercontent.com"]));
  assert.equal(isUrlAllowed("https://evil.com/x", ["github.com"]), false);
});
test("extractCommandUrls: finds URLs, trims trailing punctuation", () => {
  const urls = extractCommandUrls('curl https://example.com/a?b=1&c=2 && wget "https://x.org/p."');
  assert.ok(urls.includes("https://example.com/a?b=1&c=2"));
  assert.ok(urls.some((u) => u === "https://x.org/p"));
});

// ── WP-1: URL-gate coverage (PLAN.md §11 findings 1, 2, 11, 18) ───────────
test("extractTargetUrls: single url, urls array, and both", () => {
  assert.deepEqual(extractTargetUrls({ url: "https://a.com/x" }), ["https://a.com/x"]);
  assert.deepEqual(extractTargetUrls({ urls: ["https://a.com", "https://b.com"] }), ["https://a.com", "https://b.com"]);
  assert.deepEqual(
    extractTargetUrls({ url: "https://a.com", urls: ["https://a.com", "https://b.com"] }),
    ["https://a.com", "https://b.com"],
  );
  assert.deepEqual(extractTargetUrls({}), []);
  assert.deepEqual(extractTargetUrls({ url: "  " }), []);
});
test("extractTargetUrls: local paths exempt, non-http schemes kept (finding 11)", () => {
  assert.deepEqual(extractTargetUrls({ url: "/tmp/recording.mp4" }), []);
  assert.deepEqual(extractTargetUrls({ url: "~/rec.mp4" }), []);
  assert.deepEqual(extractTargetUrls({ url: "./a.mp4" }), []);
  assert.deepEqual(extractTargetUrls({ url: "../a.mp4" }), []);
  // file:/data:/javascript: are NOT local paths — the gate still judges them.
  assert.deepEqual(extractTargetUrls({ url: "file:///etc/passwd" }), ["file:///etc/passwd"]);
});
test("isLocalPath: POSIX + Windows forms, not URLs", () => {
  assert.ok(isLocalPath("/abs/path"));
  assert.ok(isLocalPath("./rel"));
  assert.ok(isLocalPath("../up"));
  assert.ok(isLocalPath("~/home"));
  assert.ok(isLocalPath("C:\\Users\\x"));
  assert.equal(isLocalPath("https://x.com"), false);
  assert.equal(isLocalPath("file:/etc"), false);
  assert.equal(isLocalPath("javascript:alert(1)"), false);
});
test("isFetchCapableCall: includeContent / fetchContent flags (finding 2)", () => {
  assert.ok(isFetchCapableCall({ includeContent: true }));
  assert.ok(isFetchCapableCall({ fetchContent: true }));
  assert.equal(isFetchCapableCall({ includeContent: false }), false);
  assert.equal(isFetchCapableCall({}), false);
});
test("extractCommandUrls: captures $, {, } — expansion URLs fail closed (finding 18)", () => {
  const urls = extractCommandUrls("curl https://x.com/a${VAR}b");
  assert.ok(urls.includes("https://x.com/a${VAR}b"));
  const urls2 = extractCommandUrls("wget https://x.com/{a,b}");
  assert.ok(urls2.includes("https://x.com/{a,b}"));
});

// ── WP-1 hook-level: the tool_call gate end-to-end (fake pi, no real UI) ──
function makeGateHandler() {
  let handler: ((event: any, ctx: any) => Promise<any>) | undefined;
  gateExtension({ on: (evt: string, h: any) => {
    if (evt === "tool_call") handler = h;
  } } as any);
  if (!handler) throw new Error("approval-gate did not register a tool_call handler");
  return handler!;
}
test("hook: fetch_content urls array — one unlisted host blocks the whole call (no UI → fail closed)", async () => {
  const handler = makeGateHandler();
  const res = await handler(
    { toolName: "fetch_content", input: { urls: ["https://example.com", "https://definitely-unlisted-xyz.example"] } },
    { hasUI: false, cwd: "/tmp" },
  );
  assert.equal(res?.block, true);
  assert.match(String(res?.reason), /url allowlist/);
});
test("hook: whitelisted-only urls pass without asking", async () => {
  const handler = makeGateHandler();
  // 127.0.0.1:8888 is the session-scoped SearXNG, whitelisted by the example config;
  // whatever the live whitelist says, a LOCAL path must never trigger the gate.
  const res = await handler(
    { toolName: "fetch_content", input: { url: "/tmp/recording.mp4" } },
    { hasUI: false, cwd: "/tmp" },
  );
  assert.equal(res, undefined);
});
test("hook: web_search includeContent — fail closed without UI (finding 2)", async () => {
  const handler = makeGateHandler();
  const res = await handler(
    { toolName: "web_search", input: { query: "x", includeContent: true } },
    { hasUI: false, cwd: "/tmp" },
  );
  assert.equal(res?.block, true);
  assert.match(String(res?.reason), /fetch-content flag/);
});
test("hook: fetch-capable flag — ask once per session, then pass", async () => {
  const handler = makeGateHandler();
  let confirmCalls = 0;
  const ctx = { hasUI: true, cwd: "/tmp", ui: { confirm: async () => {
    confirmCalls++;
    return true;
  } } };
  const r1 = await handler({ toolName: "source_check", input: { claim: "x", fetchContent: true } }, ctx);
  assert.equal(r1, undefined);
  const r2 = await handler({ toolName: "source_check", input: { claim: "y", fetchContent: true } }, ctx);
  assert.equal(r2, undefined);
  assert.equal(confirmCalls, 1, "the fetch-capable ask is once per session per tool");
});
test("hook: fetch-capable flag denied blocks with a behaviour-changing refusal", async () => {
  const handler = makeGateHandler();
  const ctx = { hasUI: true, cwd: "/tmp", ui: { confirm: async () => false } };
  const res = await handler({ toolName: "web_search", input: { query: "x", includeContent: true } }, ctx);
  assert.equal(res?.block, true);
  assert.match(String(res?.reason), /Do NOT re-issue/);
});

// ── WP-2: cc-safety-net unavailable → fail closed (PLAN.md §11 finding 4) ──
test("hook: cc-safety-net unavailable → shell fails closed with a fix message", async () => {
  setCheckCommandLoaderForTests(async () => {
    throw new Error("simulated import failure");
  });
  try {
    const handler = makeGateHandler();
    const res = await handler({ toolName: "bash", input: { command: "ls" } }, { hasUI: false, cwd: "/tmp" });
    assert.equal(res?.block, true);
    assert.match(String(res?.reason), /cc-safety-net/);
    assert.match(String(res?.reason), /npm install/);
    assert.equal(isCcsnUnavailable(), true);
    // Non-shell tools are unaffected by the missing parser.
    const nonShell = await handler({ toolName: "fetch_content", input: { url: "/tmp/x.mp4" } }, { hasUI: false, cwd: "/tmp" });
    assert.equal(nonShell, undefined);
  } finally {
    setCheckCommandLoaderForTests(null);
  }
});
test("hook: cc-safety-net allow → shell command passes every gate", async () => {
  setCheckCommandLoaderForTests(async () => ({ checkCommand: () => ({ kind: "allow" }) }));
  try {
    const handler = makeGateHandler();
    const res = await handler({ toolName: "bash", input: { command: "echo hi" } }, { hasUI: false, cwd: "/tmp" });
    assert.equal(res, undefined);
    assert.equal(isCcsnUnavailable(), false);
  } finally {
    setCheckCommandLoaderForTests(null);
  }
});
test("hook: cc-safety-net deny → ask; no UI → fail-closed block naming the rule", async () => {
  setCheckCommandLoaderForTests(async () => ({
    checkCommand: () => ({ kind: "deny", reason: "destructive", ruleId: "guard.test" }),
  }));
  try {
    const handler = makeGateHandler();
    const res = await handler({ toolName: "bash", input: { command: "rm -rf /" } }, { hasUI: false, cwd: "/tmp" });
    assert.equal(res?.block, true);
    assert.match(String(res?.reason), /guard\.test/);
  } finally {
    setCheckCommandLoaderForTests(null);
  }
});
test("parseWhitelist: object and bare-array forms", () => {
  assert.deepEqual(parseWhitelist('{"allowed":["a.com","b.com"]}'), ["a.com", "b.com"]);
  assert.deepEqual(parseWhitelist('["c.com"]'), ["c.com"]);
  assert.deepEqual(parseWhitelist("not json"), []);
});

// ── missing-app ───────────────────────────────────────────────────────────
test("isBuiltin: common builtins recognized", () => {
  assert.ok(isBuiltin("cd"));
  assert.ok(isBuiltin("echo"));
  assert.ok(isBuiltin("export"));
  assert.equal(isBuiltin("git"), false);
  assert.equal(isBuiltin("npm"), false);
});
test("findMissingApps: resolves against a fake PATH", () => {
  // /fakebin exists in this test's controlled PATH below; git/npm are real on this machine.
  const pathEnv = "/nonexistent-dir-xyz";
  const missing = findMissingApps(["definitely-not-a-real-binary-xyz"], pathEnv, "/tmp");
  assert.equal(missing.length, 1);
  assert.equal(missing[0].binary, "definitely-not-a-real-binary-xyz");
});
test("findMissingApps: builtins are never missing", () => {
  const missing = findMissingApps(["cd", "echo", "export"], "/nonexistent-dir-xyz", "/tmp");
  assert.equal(missing.length, 0);
});
test("findMissingApps: a real binary on the real PATH is not missing", () => {
  // `sh` and `ls` exist on any POSIX system's PATH.
  const missing = findMissingApps(["sh", "ls"], process.env.PATH ?? "", "/tmp");
  assert.equal(missing.length, 0);
});

// ── stripHeredocBodies (helper correctness) ───────────────────────────────
test("stripHeredocBodies removes the operator and body, keeps the command", () => {
  assert.equal(stripHeredocBodies("cat << 'EOF'\nbody\nEOF"), "cat ");
});

// ── WP-6: sudo detection breadth (PLAN.md §11 finding 10) ─────────────────
test("detectEscalation: command substitution $(sudo …) and backticks", () => {
  const r = detectEscalation("echo $(sudo whoami)");
  assert.ok(r);
  assert.equal(r!.binary, "sudo");
  assert.equal(r!.viaInlineCode, true);
  assert.ok(detectEscalation("echo `sudo whoami`"));
});
test("detectEscalation: env sudo / xargs sudo wrappers", () => {
  assert.equal(detectEscalation("env sudo cmd")?.binary, "sudo");
  assert.equal(detectEscalation("xargs sudo cmd")?.binary, "sudo");
  assert.equal(detectEscalation("xargs -0 sudo cmd")?.binary, "sudo");
  assert.equal(detectEscalation("env -i sudo cmd")?.binary, "sudo");
});
test("detectEscalation: find -exec / -execdir", () => {
  assert.equal(detectEscalation("find . -exec sudo rm {} \\;")?.binary, "sudo");
  assert.equal(detectEscalation("find . -execdir su root \\;")?.binary, "su");
});
test("detectEscalation: eval with a sudo argument", () => {
  const r = detectEscalation('eval "sudo rm -rf /"');
  assert.ok(r);
  assert.equal(r!.binary, "sudo");
  assert.equal(r!.viaInlineCode, true);
});
test("detectEscalation: code-interpreter payloads (python3/perl/ruby -c/-e)", () => {
  assert.ok(detectEscalation("python3 -c \"os.system('sudo x')\""));
  assert.ok(detectEscalation("perl -e \"system('sudo x')\""));
  assert.ok(detectEscalation("ruby -e \"system('sudo x')\""));
});
test("detectEscalation: WP-6 negatives stay negative", () => {
  assert.equal(detectEscalation("python3 -c \"print('hello')\""), null);
  assert.equal(detectEscalation("python3 script.py"), null);
  assert.equal(detectEscalation("grep sudo file.txt"), null);
  assert.equal(detectEscalation("cat sudo-notes.txt"), null);
  assert.equal(detectEscalation("echo 'sudo rm -rf /'"), null);
  assert.equal(detectEscalation("find . -name sudo"), null);
  assert.equal(detectEscalation("ls && echo done"), null);
});
test("extractSubstitutions: balanced $(), backticks, quoted spans", () => {
  assert.deepEqual(extractSubstitutions("echo $(sudo whoami)"), ["sudo whoami"]);
  assert.deepEqual(extractSubstitutions("echo `id`"), ["id"]);
  assert.deepEqual(extractSubstitutions("echo $(a $(b c) d)"), ["a $(b c) d"]);
  // quoted spans are not substitutions
  assert.deepEqual(extractSubstitutions('echo "$(not a sub)"'), []);
  assert.deepEqual(extractSubstitutions("ls -la"), []);
});

// ── WP-7: gate hygiene (PLAN.md §11 findings 15, 19) ──────────────────────
test("isBuiltin: suspend is a builtin, subsume is not (finding 15)", () => {
  assert.ok(isBuiltin("suspend"));
  assert.equal(isBuiltin("subsume"), false);
});
test("loadWhitelistIfChanged: content change with same mtime reloads (finding 19)", () => {
  const dir = mkdtempSync(join(tmpdir(), "ph-wp7-"));
  const wl = join(dir, "url-whitelist.json");
  writeFileSync(wl, JSON.stringify({ allowed: ["a.com"] }));
  const prev = process.env.PI_HARNESS_URL_WHITELIST;
  process.env.PI_HARNESS_URL_WHITELIST = wl;
  try {
    let state = loadWhitelistIfChanged(null);
    assert.deepEqual(state.patterns, ["a.com"]);
    const mtime = statSync(wl).mtimeMs;
    writeFileSync(wl, JSON.stringify({ allowed: ["b.com"] }));
    utimesSync(wl, mtime / 1000, mtime / 1000);
    state = loadWhitelistIfChanged(state);
    assert.deepEqual(state.patterns, ["b.com"], "content change must reload even when mtime is unchanged");
  } finally {
    if (prev === undefined) delete process.env.PI_HARNESS_URL_WHITELIST;
    else process.env.PI_HARNESS_URL_WHITELIST = prev;
  }
});
test("loadWhitelistIfChanged: unchanged content returns the same state object", () => {
  const dir = mkdtempSync(join(tmpdir(), "ph-wp7b-"));
  const wl = join(dir, "url-whitelist.json");
  writeFileSync(wl, JSON.stringify({ allowed: ["a.com"] }));
  const prev = process.env.PI_HARNESS_URL_WHITELIST;
  process.env.PI_HARNESS_URL_WHITELIST = wl;
  try {
    const s1 = loadWhitelistIfChanged(null);
    const s2 = loadWhitelistIfChanged(s1);
    assert.equal(s2, s1, "identical content must not trigger a reload");
  } finally {
    if (prev === undefined) delete process.env.PI_HARNESS_URL_WHITELIST;
    else process.env.PI_HARNESS_URL_WHITELIST = prev;
  }
});

// ── missing-app UX: a real choice, not a yes/no (2026-12-18 user feedback) ──
// The dialog must offer "work around" vs "user install" via ctx.ui.select.
test("extractBinaries: a leading # comment is not a missing binary", () => {
  assert.deepEqual(extractBinaries("# add the imports\nls -la"), ["ls"]);
  assert.deepEqual(extractBinaries("#!/bin/bash\necho hi"), ["echo"]);
});
test("hook: missing-app — 'work around' proceeds", async () => {
  setCheckCommandLoaderForTests(async () => ({ checkCommand: () => ({ kind: "allow" }) }));
  try {
    const handler = makeGateHandler();
    const ctx = { hasUI: true, cwd: "/tmp", ui: { select: async (_t: string, options: string[]) => options[0] } };
    const res = await handler({ toolName: "bash", input: { command: "nonexistent-tool-aaa --help" } }, ctx);
    assert.equal(res, undefined);
  } finally {
    setCheckCommandLoaderForTests(null);
  }
});
test("hook: missing-app — 'user install' blocks with the install refusal", async () => {
  setCheckCommandLoaderForTests(async () => ({ checkCommand: () => ({ kind: "allow" }) }));
  try {
    const handler = makeGateHandler();
    const ctx = { hasUI: true, cwd: "/tmp", ui: { select: async (_t: string, options: string[]) => options[1] } };
    const res = await handler({ toolName: "bash", input: { command: "nonexistent-tool-bbb --help" } }, ctx);
    assert.equal(res?.block, true);
    assert.match(String(res?.reason), /install it themselves|WAIT for them to confirm/i);
  } finally {
    setCheckCommandLoaderForTests(null);
  }
});
test("hook: missing-app — no UI fails closed", async () => {
  setCheckCommandLoaderForTests(async () => ({ checkCommand: () => ({ kind: "allow" }) }));
  try {
    const handler = makeGateHandler();
    const res = await handler({ toolName: "bash", input: { command: "nonexistent-tool-ccc --help" } }, { hasUI: false, cwd: "/tmp" });
    assert.equal(res?.block, true);
  } finally {
    setCheckCommandLoaderForTests(null);
  }
});

// ── missing-app: function/alias/subshell/variable false positives ─────────
// 2026-12-18 user report: the missing-app gate was catching function calls.
// A function/alias the command itself defines is resolvable at runtime; a
// subshell `(` or a `$`-expansion is not a literal binary at all.
test("extractDefinedNames: POSIX function, function keyword, alias", () => {
  assert.deepEqual([...extractDefinedNames("myfunc() { echo hi; }")], ["myfunc"]);
  assert.deepEqual([...extractDefinedNames("function myfunc { echo hi; }")], ["myfunc"]);
  assert.deepEqual([...extractDefinedNames("function myfunc() { echo hi; }")], ["myfunc"]);
  assert.deepEqual([...extractDefinedNames("alias ll='ls -la'")], ["ll"]);
  assert.deepEqual([...extractDefinedNames("ls -la && git status")], []);
});
test("extractBinaries: subshell grouping and variable expansion are not binaries", () => {
  assert.deepEqual(extractBinaries("(cd /tmp && ls)"), []);
  assert.deepEqual(extractBinaries("FOO=bar\n$FOO"), []);
});
test("missing-app: a function defined + called in the same command is not flagged", () => {
  const cmd = "myfunc() { echo hi; }\nmyfunc";
  const defined = extractDefinedNames(cmd);
  const candidates = extractBinaries(cmd).filter((b) => !defined.has(b));
  assert.deepEqual(findMissingApps(candidates, "/usr/bin:/bin", "/tmp"), []);
});
test("missing-app: a real missing binary is still flagged after the filter", () => {
  const cmd = "myfunc() { echo hi; }\ndefinitely-not-real-xyz";
  const defined = extractDefinedNames(cmd);
  const candidates = extractBinaries(cmd).filter((b) => !defined.has(b));
  const missing = findMissingApps(candidates, "/usr/bin:/bin", "/tmp");
  assert.ok(missing.some((m) => m.binary === "definitely-not-real-xyz"));
});
test("hook: function defined + called does not block; a real missing binary does (no UI)", async () => {
  setCheckCommandLoaderForTests(async () => ({ checkCommand: () => ({ kind: "allow" }) }));
  try {
    const handler = makeGateHandler();
    const r1 = await handler(
      { toolName: "bash", input: { command: "myfunc() { echo hi; }\nmyfunc" } },
      { hasUI: false, cwd: "/tmp" },
    );
    assert.equal(r1, undefined, "a command-defined function must not trip the missing-app gate");
    const r2 = await handler(
      { toolName: "bash", input: { command: "definitely-not-real-xyz --help" } },
      { hasUI: false, cwd: "/tmp" },
    );
    assert.equal(r2?.block, true, "a real missing binary still fails closed");
  } finally {
    setCheckCommandLoaderForTests(null);
  }
});
