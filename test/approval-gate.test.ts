// Unit tests for approval-gate's pure logic: shell escalation detection, URL
// allowlist matching, and missing-app resolution. Run with: npm test (vitest)
// (Node's native type-stripping loads the .ts modules directly.)
import { test } from "vitest";
import assert from "node:assert/strict";

import {
  splitCommandChain,
  tokenizeSegment,
  detectEscalation,
  extractBinaries,
  stripHeredocBodies,
} from "../extensions/approval-gate/shell.ts";
import {
  isUrlAllowed,
  matchPattern,
  normalizeUrl,
  extractCommandUrls,
  parseWhitelist,
  isShellTool,
} from "../extensions/approval-gate/gate.ts";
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
test("extractBinaries: basename of a path", () => {
  assert.deepEqual(extractBinaries("/usr/local/bin/mytool run"), ["mytool"]);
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
