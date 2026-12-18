// Shell command analysis for approval-gate: privilege-escalation detection and
// binary extraction (for the missing-app trigger). Pure and string-only so it is
// unit-testable without a shell.
//
// The chain splitter and tokenizer are ported from little-coder's
// _shared/shell-write.ts + permission-gate, because quote-awareness is what keeps
// these from firing on text that merely LOOKS like shell syntax: `grep "a | sudo
// b" file` must not read as an escalation, and `ls && sudo rm` must.
//
// Known, stated limitation: escalation hidden inside an interpreter's inline-code
// flag (`sh -c "sudo rm"`, `bash -lc 'sudo ...'`) is seen at the TOP-LEVEL
// segment as the interpreter, not as sudo. cc-safety-net (the command parser
// approval-gate delegates destructive-command checks to) is the backstop there,
// and the refusal messages tell the model not to re-route through another
// interpreter. A best-effort inline-code scan is applied below for the common
// `sh -c "<escalation>"` shape.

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

/** Wrappers that precede the real binary without changing what it is. */
const COMMAND_WRAPPERS = new Set(["command", "builtin", "nocorrect", "nohup", "time", "nice", "ionice"]);

/** The effective leading binary of a segment: strips leading VAR=value
 *  assignments and wrapper keywords, then takes the basename of the next word. */
function leadingBinary(words: string[]): string | null {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
      i++;
      continue; // VAR=value assignment
    }
    const base = (w.split("/").pop() ?? w).toLowerCase();
    if (COMMAND_WRAPPERS.has(base)) {
      i++;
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

/** Detect privilege escalation in a command. Returns the first escalation found
 *  (top-level segment, else an interpreter `-c` payload), or null.
 *
 *  Quote-aware: `echo "sudo rm"` is NOT an escalation (sudo is inside quotes, not
 *  a segment's leading binary); `ls && sudo rm` and `cat f | sudo tee /etc/x`
 *  ARE. */
export function detectEscalation(command: string): Escalation | null {
  for (const segment of splitCommandChain(command)) {
    const words = tokenizeSegment(segment);
    if (words.length === 0) continue;
    const binary = leadingBinary(words);
    if (binary && ESCALATION_BINARIES.has(binary)) {
      return { binary, segment, viaInlineCode: false };
    }
    // Best-effort: `sh -c "sudo ..."` / `bash -lc 'sudo ...'`. Find the -c flag
    // (or -lc/-lc-style bundle ending in c) and scan its argument for an
    // escalation binary at a segment start.
    if (binary && INTERPRETERS.has(binary)) {
      for (let j = 1; j < words.length; j++) {
        const w = words[j];
        if (w === "-c" || w === "--command") {
          const payload = words[j + 1];
          if (payload && escalationInPayload(payload)) {
            return { binary, segment, viaInlineCode: true };
          }
          break;
        }
        // bundled short flags like -lc, -xc: the last char being 'c' means -c
        if (/^-[A-Za-z]*c[A-Za-z]*$/.test(w) && w.length > 1 && w.includes("c")) {
          const payload = words[j + 1];
          if (payload && escalationInPayload(payload)) {
            return { binary, segment, viaInlineCode: true };
          }
          break;
        }
        if (!w.startsWith("-")) break; // first non-flag word = script file, stop
      }
    }
  }
  return null;
}

/** Scan an interpreter `-c` payload for an escalation at any segment start. */
function escalationInPayload(payload: string): boolean {
  for (const segment of splitCommandChain(payload)) {
    const words = tokenizeSegment(segment);
    const binary = leadingBinary(words);
    if (binary && ESCALATION_BINARIES.has(binary)) return true;
  }
  return false;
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
  if (word.includes("=")) return false;
  if (word.includes("$(") || word.includes(")") || word.includes("}")) return false;
  return !SHELL_KEYWORDS.has(word);
}

export function extractBinaries(command: string): string[] {
  const out: string[] = [];
  for (const segment of splitCommandChain(command)) {
    const words = tokenizeSegment(segment);
    const binary = leadingBinary(words);
    if (binary && isBinaryToken(binary)) out.push(binary);
  }
  return out;
}
