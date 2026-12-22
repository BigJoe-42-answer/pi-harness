// Missing-application detection for approval-gate's §4.1 "application not
// available" trigger: a command whose leading binary is not resolvable should
// pause and ask (offer alternatives, name the install command) rather than fail
// at runtime and invite the model to retry through another tool.
//
// Best-effort by nature: this checks the EXTENSION process's PATH, which is not
// guaranteed to equal the PATH pi's bash tool uses, and it cannot see shell
// functions or aliases. So the refusal wording says "does not appear to be
// available", never "is not installed", and the trigger is conservative — it
// only fires for a non-builtin binary that is absent from every PATH directory.

import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

/** Common POSIX shell builtins: provided by the shell, not files on PATH. A
 *  command starting with one of these is never "missing an application". Incomplete
 *  on purpose — an unknown word that is not on PATH is exactly what we want to
 *  catch, so under-listing builtins is the safer error. */
const SHELL_BUILTINS = new Set([
  "cd", "echo", "printf", "export", "set", "unset", "alias", "unalias", "source",
  ".", "test", "[", "true", "false", "return", "exit", "break", "continue",
  "local", "readonly", "shift", "eval", "exec", "trap", "wait",
  "declare", "typeset", "getopts", "let", "mapfile", "readarray", "read",
  "history", "fc", "jobs", "bg", "fg", "kill", "pwd", "umask", "ulimit",
  "times", "dirs", "pushd", "popd", "bind", "complete", "compgen", "builtin",
  "command", "caller", "disown", "hash", "suspend", "type", "whence",
]);

export function isBuiltin(binary: string): boolean {
  return SHELL_BUILTINS.has(binary);
}

/** True when `binary` resolves to an executable: an absolute/relative path that
 *  exists and is executable, or a name found in one of the PATH directories. */
export function isBinaryAvailable(binary: string, pathEnv: string = process.env.PATH ?? "", cwd: string = process.cwd()): boolean {
  const expanded = expandHome(binary);
  if (isAbsolute(expanded) || expanded.includes("/")) {
    const p = isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
    return isExecutable(p);
  }
  for (const dir of pathEnv.split(":")) {
    if (!dir) continue;
    const candidate = join(dir, expanded);
    if (isExecutable(candidate)) return true;
  }
  return false;
}

/** Expand a leading `~` / `~/` to the home directory. The shell does this before
 *  exec, so `~/.local/bin/freecad-mcp` names a real path; without expansion the
 *  gate resolved it against the cwd and reported a missing application
 *  (2026-12-22 user report). */
function expandHome(p: string): string {
  const home = process.env.HOME ?? "";
  if (!home) return p;
  if (p === "~") return home;
  if (p.startsWith("~/")) return home + p.slice(1);
  return p;
}

function isExecutable(p: string): boolean {
  try {
    const st = statSync(p);
    if (!st.isFile()) return false;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface MissingApp {
  binary: string;
}

/** The leading binaries of `command` that are not shell builtins and do not
 *  resolve on PATH — the applications the missing-app trigger would pause on.
 *  Empty when everything resolves (or the command is all builtins). */
export function findMissingApps(
  binaries: readonly string[],
  pathEnv: string = process.env.PATH ?? "",
  cwd: string = process.cwd(),
): MissingApp[] {
  const out: MissingApp[] = [];
  const seen = new Set<string>();
  for (const binary of binaries) {
    if (seen.has(binary)) continue;
    seen.add(binary);
    if (isBuiltin(binary)) continue;
    if (!isBinaryAvailable(binary, pathEnv, cwd)) out.push({ binary });
  }
  return out;
}

/** Refusal text for a missing application (§4.1): name what is missing, offer the
 *  user the install decision, forbid silent substitution. Used when the call is
 *  blocked WITHOUT an explicit user decision (dialog cancelled, or no UI to ask
 *  in — fail closed). */
export function missingAppRefusalReason(binary: string, command: string): string {
  return (
    `approval-policy (§4.1 missing-app): "${binary}" does not appear to be available on this system, ` +
    `so the command could not run: ${command}\n` +
    `Do NOT silently substitute a different tool or re-route through another interpreter to get the same ` +
    `effect — that defeats a limit the user set on purpose. Tell the user which application is missing, ` +
    `name the exact install command if you know it (e.g. the package manager for this distro), offer any ` +
    `alternative that accomplishes the same result, and ask them to confirm before proceeding. ` +
    `Then continue with the rest of the task that does not need the missing application.`
  );
}

/** Refusal text for the explicit "user will install it" decision: the user chose
 *  to install the application themselves, so the model must NOT substitute or
 *  work around — it names the install command and waits for confirmation. */
export function missingAppUserInstallRefusalReason(binary: string, command: string): string {
  return (
    `approval-policy (§4.1 missing-app): "${binary}" is not installed, and the user chose to install it ` +
    `themselves, so the command was blocked: ${command}\n` +
    `Do NOT substitute a different tool and do NOT re-route through another interpreter to get the same ` +
    `effect. Tell the user the exact install command for "${binary}" (e.g. via their package manager), ` +
    `then WAIT for them to confirm it is installed before retrying this command. Meanwhile, continue with ` +
    `the rest of the task that does not need the missing application.`
  );
}
