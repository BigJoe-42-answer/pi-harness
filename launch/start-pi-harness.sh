#!/bin/bash
# pi-harness launcher — the shared entry point behind the Desktop entries.
#
# Owns the session-scoped SearXNG container (start on launch, stop when the LAST
# session exits), sets the agent dir + env, and execs pi with the harness's OWN
# extensions loaded via -e (approval-gate, benchmark-profiles). Community
# packages (pi-subagents, pi-web-access, pi-agent-browser-native) are pinned in
# the agent dir's settings.json and load automatically; the harness extensions
# are NOT packages, so they are passed explicitly here.
#
# Why -e instead of `pi install ./`: the harness extensions import cc-safety-net
# from THIS repo's node_modules, so pi must run with the repo as cwd and the
# extension paths resolved against it. -e is explicit and proven (PLAN.md §7).
#
# Extra args pass through to pi, e.g.:
#   launch/start-pi-harness.sh --model strata/qwen4-35b-a3b-ud-q6_k_xl
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# ── agent dir + web-search env ─────────────────────────────────────────────
# PI_HARNESS_AGENT_DIR overrides; default lives under XDG config home so the
# repo stays clean and settings survive a repo move. install.sh materialises it.
export PI_CODING_AGENT_DIR="${PI_HARNESS_AGENT_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/pi-harness/agent}"
export SEARXNG_URL="${SEARXNG_URL:-http://127.0.0.1:8888}"
# pi-web-access reads its config from the agent dir (web-search.json); the
# launcher makes sure the env matches what that file says.
export PI_HARNESS_WEB_PROVIDER="${PI_HARNESS_WEB_PROVIDER:-searxng}"

# ── strata API key ────────────────────────────────────────────────────────
# models.json references $LLAMACPP_API_KEY; pi resolves it from the env. Source
# the key file when the var is not already set (little-coder transport convention:
# $STRATA_KEY_FILE, else ~/.config/strata/key). Absent key → pi will fail to
# auth, which is louder than a silent wrong-model fallback.
if [ -z "${LLAMACPP_API_KEY:-}" ]; then
  _ph_key_file="${STRATA_KEY_FILE:-$HOME/.config/strata/key}"
  if [ -f "$_ph_key_file" ]; then
    LLAMACPP_API_KEY="$(tr -d ' \t\r\n' < "$_ph_key_file")"
    export LLAMACPP_API_KEY
  fi
fi

# ── session-scoped SearXNG (reuse → start → warn-and-continue) ─────────────
# Reuse an already-reachable SearXNG (another session, or little-coder's
# lc-searxng) instead of fighting over the port; only start our own unit when
# nothing answers. Never block a session start on SearXNG: if it never comes
# up, warn and CONTINUE — web_search then falls back to DuckDuckGo (or fails
# loudly naming the URL) rather than the launcher hanging forever.
PH_SEARXNG_UNIT="pi-harness-searxng.service"
PH_SEARXNG_OWNED=no
PH_CHILD_PID=0

ph_searxng_reachable() {
  curl -fsS -m 2 -o /dev/null "$SEARXNG_URL/" 2>/dev/null
}

ph_searxng_start() {
  if ph_searxng_reachable; then
    echo "pi-harness: reusing SearXNG already running at $SEARXNG_URL." >&2
    return 0
  fi
  # systemctl --user start is idempotent: a container left running by a crashed
  # previous session is simply reused (the leak is self-healing).
  # --no-block is load-bearing: quadlet's podman-user-wait-network-online
  # dependency (Wants=) can stall a BLOCKING start for the full unit timeout
  # (90s measured 2026-12-23) before the container even begins, freezing the
  # terminal before pi paints. With --no-block the call returns at once and
  # the curl poll below decides readiness; the unit itself still starts.
  if ! systemctl --user start --no-block "$PH_SEARXNG_UNIT" 2>/dev/null; then
    echo "WARNING: $PH_SEARXNG_UNIT could not be started — is launch/pi-harness-searxng.container installed under ~/.config/containers/systemd/? web_search will fall back to DuckDuckGo." >&2
    return 0
  fi
  PH_SEARXNG_OWNED=yes
  local i
  for i in $(seq 1 15); do
    ph_searxng_reachable && return 0
    sleep 1
  done
  echo "WARNING: SearXNG at $SEARXNG_URL did not answer within 15s — check: systemctl --user status $PH_SEARXNG_UNIT. web_search will report the failure." >&2
}

ph_searxng_stop() {
  [ "$PH_SEARXNG_OWNED" = yes ] || return 0
  # Multi-session guard: two windows share one container, and the first one
  # closing must not cut the second off. Match the REAL session process (the pi
  # binary this launcher spawned), anchored to THIS checkout's node_modules so a
  # different pi-harness checkout — or any process merely carrying a bare
  # "pi-harness/node_modules" string — does not count (PLAN.md §11 WP-8).
  #   * $HERE is escaped for ERE so a path with regex metacharacters (&, |, .,
  #     [ ]) stays literal; the "/node_modules/" suffix keeps a sibling like
  #     "pi-harness-2" from matching.
  #   * Both command-line forms are matched: the .bin/pi symlink and the
  #     resolved @earendil-works package path (the shebang may surface either).
  #   * OUR child is excluded — it may still be alive while this trap runs and
  #     would otherwise look like "another session".
  # Best effort by design (a missed match only means SearXNG is left up a bit
  # longer; the container is session-scoped and self-healing).
  local here_re
  here_re="$(printf '%s' "$HERE" | sed 's/[][\.^$*+?(){}|]/\\&/g')"
  if pgrep -f "${here_re}/node_modules/(\.bin/pi|@earendil-works)" 2>/dev/null | grep -vx -- "$PH_CHILD_PID" | grep -q .; then
    echo "pi-harness: another session is still running — leaving $PH_SEARXNG_UNIT up." >&2
    return 0
  fi
  systemctl --user stop "$PH_SEARXNG_UNIT" 2>/dev/null || true
}

ph_exit() {
  local rc=$?
  ph_searxng_stop
  exit "$rc"
}
trap ph_exit EXIT

ph_searxng_start

# ── exec pi with the harness extensions ────────────────────────────────────
# Run from the repo so -e extension paths and the cc-safety-net import (in
# approval-gate) resolve against THIS repo's node_modules. The harness
# extensions are loaded with -e; community packages load from settings.json.
#
# The pi binary is this repo's pinned devDependency (node_modules/.bin/pi).
# The <&0 is load-bearing: a non-interactive bash redirects a background job's
# stdin from /dev/null, so without it the TUI sees immediate EOF and the window
# closes the moment it opens.
PI_BIN="$HERE/node_modules/.bin/pi"
if [ ! -x "$PI_BIN" ]; then
  echo "ERROR: pi not found at $PI_BIN — run ./install.sh first." >&2
  exit 1
fi

"$PI_BIN" \
  -e "$HERE/extensions/approval-gate/index.ts" \
  -e "$HERE/extensions/benchmark-profiles/index.ts" \
  -e "$HERE/extensions/serving-model/index.ts" \
  "$@" <&0 &
PH_CHILD_PID=$!
wait "$PH_CHILD_PID"
exit $?
