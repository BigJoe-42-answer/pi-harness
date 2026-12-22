// Shell command analysis for approval-gate: privilege-escalation detection and
// binary extraction (for the missing-app trigger). Pure and string-only so it is
// unit-testable without a shell.
//
// The chain splitter and tokenizer are ported from little-coder's
// _shared/shell-write.ts + permission-gate, because quote-awareness is what keeps
// these from firing on text that merely LOOKS like shell syntax: `grep "a | sudo
// b" file` must not read as an escalation, and `ls && sudo rm` must.
//
// Detection breadth (PLAN.md §11 WP-6, finding 10): beyond a segment's leading
// binary, detectEscalation also sees escalation through `env`/`xargs` wrappers,
// `find -exec`, `eval`, command substitution (`$(…)`, backticks), shell
// interpreter `-c` payloads, and code-interpreter (`python3`/`perl`/`ruby`)
// `-c`/`-e` payloads (whole-word token scan — false positives like
// `print('sudo')` are acceptable: the gate asks, the user approves).
//
// Known, stated limitation: detection is BEST-EFFORT. Exotic re-routes (a
// script file that calls sudo, an encoded payload, a binary the tokenizer
// cannot see) can still slip past. cc-safety-net (the command parser approval-
// gate delegates destructive-command checks to) is the backstop for destructive
// commands, and the refusal messages tell the model not to re-route through
// another interpreter.

/** An operator/keyword through which a command chains into the next. */
const CHAIN_OPERATORS = ["&&", "||", ";", "|", "\n"];

/** Walk `cmd` once, tracking quote state, and hand each character to `visit`.
 *  A backslash escape outside single quotes hides the next character; inside
 *  single quotes a backslash is literal. */
function scan(cmd: string, visit: (ch: string, index: number, quoted: boolean) => void): void {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote === null && ch === "\\") {
      i++; // skip the escaped character entirely
      continue;
    }
    if (quote === "'" && ch === "\\") {
      visit(ch, i, true);
      continue;
    }
    if (quote === null && (ch === '"' || ch === "'")) {
      quote = ch;
      continue;
    }
    if (quote !== null && ch === quote) {
      quote = null;
      continue;
    }
    visit(ch, i, quote !== null);
  }
}

// `<< DELIM`, `<<-DELIM`, `<<'DELIM'`, `<<"DELIM"`. `<<<` is a here-string (no
// body to strip) and must not match, hence the guard on a third `<`.
const HEREDOC_START = /<<-?[ \t]*(?:'([^']*)'|"([^"]*)"|([A-Za-z_][A-Za-z0-9_]*))/;

/** Remove heredoc bodies, leaving the command line that opened them. A heredoc
 *  body is data, not syntax; an apostrophe in it (`don't`) would otherwise leave
 *  the quote scanner stuck mid-string for everything after it. */
export function stripHeredocBodies(cmd: string): string {
  let out = cmd;
  let searchFrom = 0;
  for (let guard = 0; guard < 32; guard++) {
    const rest = out.slice(searchFrom);
    const m = HEREDOC_START.exec(rest);
    if (!m || m.index === undefined) break;
    const at = searchFrom + m.index;
    if (out[at + 2] === "<") {
      searchFrom = at + 3; // `<<<` here-string — nothing to strip
      continue;
    }
    const delim = m[1] ?? m[2] ?? m[3] ?? "";
    const bodyStart = out.indexOf("\n", at + m[0].length);
    if (bodyStart === -1 || !delim) {
      searchFrom = at + m[0].length;
      continue;
    }
    const lines = out.slice(bodyStart + 1).split("\n");
    let consumed = 0;
    let closed = false;
    for (const line of lines) {
      consumed += line.length + 1;
      if (line.trim() === delim) {
        closed = true;
        break;
      }
    }
    const bodyEnd = closed ? Math.min(bodyStart + consumed, out.length) : out.length;
    out = out.slice(0, at) + out.slice(bodyEnd);
    searchFrom = at;
  }
  return out;
}

/** Split a command line into the individual commands it runs, on unquoted
 *  `&&`, `||`, `;`, `|` and newlines. Heredoc bodies are stripped first. */
export function splitCommandChain(raw: string): string[] {
  const cmd = stripHeredocBodies(raw);
  const cuts: Array<{ at: number; len: number }> = [];
  scan(cmd, (_ch, i, quoted) => {
    if (quoted) return;
    for (const op of CHAIN_OPERATORS) {
      if (cmd.startsWith(op, i)) {
        const last = cuts[cuts.length - 1];
        if (last && i < last.at + last.len) return; // don't double-cut `&&`
        cuts.push({ at: i, len: op.length });
        return;
      }
    }
  });
  const segments: string[] = [];
  let start = 0;
  for (const cut of cuts) {
    segments.push(cmd.slice(start, cut.at));
    start = cut.at + cut.len;
  }
  segments.push(cmd.slice(start));
  return segments.map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Split one command segment into argv-ish words, respecting single/double
 *  quotes so a flag inside a quoted string is not mistaken for a real one. */
export function tokenizeSegment(segment: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let esc = false;
  let started = false;
  for (const ch of segment) {
    if (esc) {
      cur += ch;
      esc = false;
      started = true;
      continue;
    }
    if (ch === "\\") {
      esc = true;
      started = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      started = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) out.push(cur);
      cur = "";
      started = false;
      continue;
    }
    cur += ch;
    started = true;
  }
  if (started) out.push(cur);
  return out;
}

/** Binaries that grant root / escalate privileges. `su` with no args opens a
 *  root shell; `sudo -u user`, `sudo cmd`, `doas cmd`, `pkexec cmd` all escalate. */
const ESCALATION_BINARIES = new Set(["sudo", "doas", "pkexec", "su"]);

/** Interpreters whose inline-code flag (`-c`) can hide an escalation. */
const INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

/** Code interpreters whose `-c`/`-e` payload can hide an escalation inside code
 *  (not just a shell command): their payloads get a whole-word token scan
 *  instead of a command-chain scan (PLAN.md §11 WP-6). */
const CODE_INTERPRETERS = new Set(["python3", "python", "perl", "ruby"]);

/** An escalation binary as a standalone token inside a code payload. Word
 *  boundaries keep `subsu…`/`resume` from matching; a bare `sudo`/`doas`/
 *  `pkexec`/`su` token in quotes or code counts. */
const ESCALATION_TOKEN_RE = /(^|[^A-Za-z0-9_])(sudo|doas|pkexec|su)([^A-Za-z0-9_]|$)/;

/** Wrappers that precede the real binary without changing what it is. `env` and
 *  `xargs` added per PLAN.md §11 WP-6: `env sudo …` and `xargs sudo …` are the
 *  same escalation as bare `sudo …`. */
const COMMAND_WRAPPERS = new Set(["command", "builtin", "nocorrect", "nohup", "time", "nice", "ionice", "env", "xargs"]);

/** The effective leading binary of a segment: strips leading VAR=value
 *  assignments and wrapper keywords, then takes the basename of the next word.
 *  Flags directly after a wrapper belong to the wrapper (`env -i`, `xargs -0`,
 *  `nohup -h`) and are skipped so the real binary is still found. */
function leadingBinary(words: string[]): string | null {
  let i = 0;
  let sawWrapper = false;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue; // VAR=value assignment
    }
    const base = (w.split("/").pop() ?? w).toLowerCase();
    if (COMMAND_WRAPPERS.has(base)) {
      sawWrapper = true;
      i++;
      continue;
    }
    if (sawWrapper && w.startsWith("-")) {
      i++; // wrapper's own flag (env -i, xargs -0, nohup -h)
      continue;
    }
    return base;
  }
  return null;
}

export interface Escalation {
  /** The binary that escalates (sudo/doas/pkexec/su), or the interpreter hiding it. */
  binary: string;
  /** The full segment that escalated, for the refusal message. */
  segment: string;
  /** True when the escalation was found inside an interpreter's -c payload. */
  viaInlineCode: boolean;
}

/** Detect privilege escalation in a command. Returns the first escalation found,
 *  or null.
 *
 *  Quote-aware: `echo "sudo rm"` is NOT an escalation (sudo is inside quotes, not
 *  a segment's leading binary); `ls && sudo rm` and `cat f | sudo tee /etc/x`
 *  ARE. Detection breadth (PLAN.md §11 WP-6): leading binary, `env`/`xargs`
 *  wrappers, `find -exec`, `eval`, command substitution (`$(…)`, backticks),
 *  shell `-c` payloads, and code-interpreter `-c`/`-e` payloads. Best-effort —
 *  see the file header for the stated limitation. */
export function detectEscalation(command: string): Escalation | null {
  for (const segment of splitCommandChain(command)) {
    const words = tokenizeSegment(segment);
    if (words.length === 0) continue;
    const binary = leadingBinary(words);
    if (binary && ESCALATION_BINARIES.has(binary)) {
      return { binary, segment, viaInlineCode: false };
    }
    // `find … -exec sudo …` / `-execdir`: the token after the flag is the
    // executed binary.
    if (binary === "find") {
      for (let j = 1; j < words.length - 1; j++) {
        if (words[j] === "-exec" || words[j] === "-execdir") {
          const cand = (words[j + 1].split("/").pop() ?? words[j + 1]).toLowerCase();
          if (ESCALATION_BINARIES.has(cand)) {
            return { binary: cand, segment, viaInlineCode: false };
          }
        }
      }
    }
    // `sh -c "sudo ..."` / `bash -lc 'sudo ...'`: scan the -c payload as a
    // command chain.
    if (binary && INTERPRETERS.has(binary)) {
      const payload = inlineCodePayload(words);
      const esc = payload ? escalationBinaryInPayload(payload) : null;
      if (esc) return { binary: esc, segment, viaInlineCode: true };
    }
    // `python3 -c "os.system('sudo …')"` / `perl -e …`: whole-word token scan.
    if (binary && CODE_INTERPRETERS.has(binary)) {
      const payload = inlineCodePayload(words, ["-c", "-e", "--command"]);
      if (payload && ESCALATION_TOKEN_RE.test(payload)) {
        const m = ESCALATION_TOKEN_RE.exec(payload);
        return { binary: m![2], segment, viaInlineCode: true };
      }
    }
    // `eval "sudo …"`: the argument is a command chain.
    if (binary === "eval") {
      for (let j = 1; j < words.length; j++) {
        const esc = escalationBinaryInPayload(words[j]);
        if (esc) return { binary: esc, segment, viaInlineCode: true };
      }
    }
    // Command substitution: `$(sudo …)` and `` `sudo …` `` payloads.
    for (const sub of extractSubstitutions(segment)) {
      const esc = escalationBinaryInPayload(sub);
      if (esc) return { binary: esc, segment, viaInlineCode: true };
    }
  }
  return null;
}

/** The argument of an interpreter's inline-code flag: `-c`/`--command` (or a
 *  bundled short flag ending in c, like `-lc`), plus any extra `flags`
 *  (`-e` for perl/ruby). Returns null when there is no such flag. */
function inlineCodePayload(words: string[], flags: string[] = ["-c", "--command"]): string | null {
  for (let j = 1; j < words.length; j++) {
    const w = words[j];
    if (flags.includes(w)) return words[j + 1] ?? null;
    // bundled short flags like -lc, -xc: the last char being 'c' means -c
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(w) && w.length > 1 && w.includes("c")) {
      return words[j + 1] ?? null;
    }
    if (!w.startsWith("-")) break; // first non-flag word = script file, stop
  }
  return null;
}

/** Scan an interpreter `-c` payload for an escalation at any segment start.
 *  Returns the escalation binary found, or null. */
function escalationBinaryInPayload(payload: string): string | null {
  for (const segment of splitCommandChain(payload)) {
    const words = tokenizeSegment(segment);
    const binary = leadingBinary(words);
    if (binary && ESCALATION_BINARIES.has(binary)) return binary;
  }
  return null;
}

/** Extract command-substitution payloads — `$(…)` (balanced, quote-aware) and
 *  backtick spans — from a raw segment. Best-effort (PLAN.md §11 WP-6): an
 *  unbalanced `$(…)` (split across chain segments by an inner unquoted `|`)
 *  still yields its text, scanned to end-of-segment. */
export function extractSubstitutions(segment: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const q = ch;
      i++;
      while (i < segment.length && segment[i] !== q) {
        if (q === '"' && segment[i] === "\\") i++;
        i++;
      }
      i++;
      continue;
    }
    if (ch === "$" && segment[i + 1] === "(") {
      let depth = 1;
      let j = i + 2;
      let payload = "";
      let quote: string | null = null;
      while (j < segment.length) {
        const c = segment[j];
        if (quote !== null) {
          if (quote === '"' && c === "\\") {
            payload += c + (segment[j + 1] ?? "");
            j += 2;
            continue;
          }
          payload += c;
          if (c === quote) quote = null;
          j++;
          continue;
        }
        if (c === "'" || c === '"') {
          quote = c;
          payload += c;
          j++;
          continue;
        }
        if (c === "\\") {
          payload += c + (segment[j + 1] ?? "");
          j += 2;
          continue;
        }
        if (c === "(") {
          depth++;
          payload += c;
          j++;
          continue;
        }
        if (c === ")") {
          depth--;
          j++;
          if (depth === 0) break;
          payload += c;
          continue;
        }
        payload += c;
        j++;
      }
      if (payload.trim()) out.push(payload);
      i = j;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      let payload = "";
      while (j < segment.length && segment[j] !== "`") {
        if (segment[j] === "\\") {
          payload += segment[j + 1] ?? "";
          j += 2;
          continue;
        }
        payload += segment[j];
        j++;
      }
      if (payload.trim()) out.push(payload);
      i = j + 1;
      continue;
    }
    i++;
  }
  return out;
}

/** Every effective leading binary across the command's segments, in order —
 *  the candidates the missing-app trigger checks against PATH. Duplicates kept
 *  (each is a separate execution point). */
/** Shell control keywords and non-binary tokens that must never be treated as
 *  applications by the missing-app trigger. Two false-positive classes caught in
 *  live TUI testing (2026-12-18): (1) loop/conditional keywords (`for`, `do`,
 *  `done`, …) become the leading binary of their own segment; (2) a flag after a
 *  skipped `VAR=...` assignment inside command substitution (`F=$(ls -t | …)`
 *  yields `-t` as the "binary"). Keyword-led segments are skipped whole
 *  (conservative: missing-app detection is best-effort by design). */
const SHELL_KEYWORDS = new Set([
  "for", "do", "done", "if", "then", "else", "elif", "fi", "while", "until",
  "case", "esac", "in", "select", "function", "coproc", "time", "[[", "]]",
  "{", "}", "!", "and", "or",
]);

/** True when a token can be an application binary: not a shell keyword, not a
 *  flag, not an assignment/substitution artifact. (Not exported: covered by
 *  extractBinaries tests.) */
function isBinaryToken(word: string): boolean {
  if (!word) return false;
  if (word.startsWith("-")) return false;
  // A leading `#` is a shell comment (or a shebang), never an application —
  // caught live 2026-12-18 when a `# comment` line in a multi-line command was
  // parsed as a missing binary and tripped the missing-app trigger.
  if (word.startsWith("#")) return false;
  // A leading `(` is a subshell/grouping operator (`(cd /tmp && ls)` yields the
  // token `(cd`), and a leading `$` is a variable/parameter expansion (`$FOO`
  // used as a command). Neither is a literal application name — both were
  // false-positive "missing app" candidates (2026-12-18 user report).
  if (word.startsWith("(") || word.startsWith("$")) return false;
  if (word.includes("=")) return false;
  if (word.includes("$(") || word.includes(")") || word.includes("}")) return false;
  // A redirection is never an application. Caught live 2026-12-22: the segment
  // `2>&1 | head` (a stray redirect opening a chain segment) yielded `2>&1` as
  // the leading binary and tripped the missing-app trigger.
  if (word.includes(">") || word.includes("<")) return false;
  return !SHELL_KEYWORDS.has(word);
}

/** Names the command itself defines as shell functions or aliases — these are
 *  resolvable at runtime and must NOT be treated as missing applications.
 *  Catches the 2026-12-18 user report: a function defined and called in the same
 *  command (`myfunc() { … }; myfunc`) had its CALL flagged as a missing app.
 *  Best-effort by design (conservative: a name we fail to see as defined only
 *  means we might flag it, and the gate asks the user rather than guessing).
 *
 *  Recognised forms:
 *    name() { … }   /  name() ( … )     — POSIX function definition
 *    function name { … }  /  function name() { … }
 *    alias name=…                              — alias definition
 *  Exported for testing. */
export function extractDefinedNames(command: string): Set<string> {
  const names = new Set<string>();
  const collect = (re: RegExp): void => {
    let m: RegExpExecArray | null;
    while ((m = re.exec(command)) !== null) names.add(m[1]);
  };
  // name() followed by { or ( — a definition, not a call (a call is not followed
  // by an opening brace/paren). The leading class anchors the name at a word
  // boundary (start, whitespace, or a chain/brace operator).
  collect(/(?:^|[\s;|&({])([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*[{(]/g);
  // function name … (the optional ! is bash's `function !name` form)
  collect(/(?:^|[\s;|&])function\s+!?([A-Za-z_][A-Za-z0-9_]*)/g);
  // alias name=…
  collect(/(?:^|[\s;|&])alias\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/g);
  return names;
}

/** Like `leadingBinary`, but keeps a path-qualified word intact (`./install.sh`,
 *  `~/.local/bin/freecad-mcp`, `/usr/local/bin/mytool`) instead of reducing it to
 *  its basename. Basename-ifying a path made the missing-app check look the name
 *  up on PATH, where it is not — so `./install.sh --searxng` and
 *  `~/.local/bin/freecad-mcp --version` were both flagged as missing applications
 *  (2026-12-22 user report). Escalation detection still uses `leadingBinary`,
 *  which wants the basename (`/usr/bin/sudo` is still `sudo`). */
function leadingBinaryRaw(words: string[]): string | null {
  let i = 0;
  let sawWrapper = false;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue;
    }
    const base = (w.split("/").pop() ?? w).toLowerCase();
    if (COMMAND_WRAPPERS.has(base)) {
      sawWrapper = true;
      i++;
      continue;
    }
    if (sawWrapper && w.startsWith("-")) {
      i++;
      continue;
    }
    // Keep the path form so availability is checked against the path itself.
    return w.includes("/") ? w : base;
  }
  return null;
}

export function extractBinaries(command: string): string[] {
  const out: string[] = [];
  for (const segment of splitCommandChain(command)) {
    const words = tokenizeSegment(segment);
    if (words.length === 0) continue;
    // A segment whose first word starts with `#` is a shell comment or a
    // shebang (`#!/bin/bash`) — never an application. Checked on the RAW first
    // word, because leadingBinary would reduce `#!/bin/bash` to the basename
    // `bash` and lose the `#`. Caught live 2026-12-18: a `# comment` line in a
    // multi-line command tripped the missing-app trigger.
    if (words[0].startsWith("#")) continue;
    const binary = leadingBinaryRaw(words);
    if (binary && isBinaryToken(binary)) out.push(binary);
  }
  return out;
}
