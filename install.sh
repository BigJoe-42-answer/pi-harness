#!/bin/bash
# pi-harness installer. Idempotent — safe to re-run after a version bump.
#
#   ./install.sh            # core: deps + agent dir + pinned community packages
#   ./install.sh --desktop  # + Desktop launcher + icon (~/Desktop + application menu)
#   ./install.sh --searxng  # + install the session-scoped SearXNG quadlet
#
# Requires: node >= 22.19 AND python3 (JSON stripping + .desktop substitution).
#
# Config files are WRITE-ONCE: settings.json, web-search.json, models.json,
# approval-policy.json, protokoll.json, pi-lens.json, hermes-memory-config.json
# and url-whitelist.json are only materialised when absent, so re-running this
# installer never clobbers user edits. To re-materialise defaults, delete the
# file and re-run. Consequence for pin bumps: a new package pin added to
# settings.json.example will NOT reach an existing settings.json — merge it in
# by hand (docs/PINNING.md bump checklist, step 4).
#
# What it does (PLAN.md §7):
#   1. check node >= 22.19 (pi's floor)
#   2. npm install --ignore-scripts  (cc-safety-net library + pinned pi devDep)
#   3. materialise the agent dir from settings/*.example (settings, web-search,
#      models, approval-policy), deploy skills/ as pi user skills, and the url
#      whitelist under the XDG config home
#   4. `pi install` the exact-pinned community packages (pi-subagents,
#      pi-web-access, pi-agent-browser-native) — these load from the agent dir's
#      settings.json packages[]. cc-safety-net is NOT a pi package: approval-gate
#      uses it as a library (step 2).
#   5. chmod the launcher
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGENT_DIR="${PI_HARNESS_AGENT_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/pi-harness/agent}"
CFG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
WANT_DESKTOP=0
WANT_SEARXNG=0
for arg in "$@"; do
  case "$arg" in
    --desktop) WANT_DESKTOP=1 ;;
    --searxng) WANT_SEARXNG=1 ;;
    *) echo "unknown option: $arg (try --desktop or --searxng)" >&2; exit 2 ;;
  esac
done

# Exact pins — bump ONLY after reading each package's changelog (PLAN.md §7).
# One extension per capability slot (§9). Exclusions with evidence in
# reports/phase2-full-stack-report.md: pi-session-recall (session_search name
# hard-conflicts with pi-hermes-memory) and pi-lsp (lost the lens/lsp bake-off).
PACKAGES=(
  "npm:pi-subagents@0.91.0"
  "npm:pi-web-access@0.49.0"
  "npm:pi-agent-browser-native@0.9.92"
  "npm:pi-protokoll@0.9.14"
  "npm:pi-hermes-memory@0.14.2"
  "npm:@juicesharp/rpiv-todo@2.16.0"
  "npm:@narumitw/pi-plan-mode@0.68.0"
  "npm:pi-checkpoints@0.1.1"
  "npm:pi-background@0.4.19"
  "npm:pi-interactive-shell@0.18.0"
  "npm:pi-lens@4.7.0"
)

echo "==> pi-harness install"
echo "    repo:      $HERE"
echo "    agent dir: $AGENT_DIR"

# ── 1. node check ──────────────────────────────────────────────────────────
if ! command -v node >/dev/null 2>&1; then
  echo "ERROR: node not found. pi-harness needs node >= 22.19 (pi's floor)." >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
NODE_FULL="$(node -p 'process.versions.node')"
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "ERROR: node $NODE_FULL is too old — pi needs >= 22.19.0." >&2
  exit 1
fi
echo "==> node $NODE_FULL ok"

# ── 2. repo dependencies (--ignore-scripts: supply-chain posture) ──────────
echo "==> npm install --ignore-scripts (cc-safety-net + pi devDep)"
cd "$HERE"
npm install --ignore-scripts --no-audit --no-fund

# ── 3. materialise the agent dir from the examples ─────────────────────────
echo "==> agent dir: $AGENT_DIR"
mkdir -p "$AGENT_DIR"
copy_example() { # <src.example> <dest-name> [only-if-absent]
  local src="$HERE/settings/$1" dst="$AGENT_DIR/$2" flag="${3:-}"
  [ -f "$src" ] || { echo "    missing example: $src" >&2; return 0; }
  if [ "$flag" = "keep" ] && [ -f "$dst" ]; then
    echo "    keeping existing $2"
    return 0
  fi
  # Strip the _comment documentation key so the live file is clean pi config.
  python3 - "$src" "$dst" <<'PY'
import json, sys
src, dst = sys.argv[1], sys.argv[2]
with open(src) as f:
    doc = json.load(f)
doc.pop("_comment", None)
with open(dst, "w") as f:
    json.dump(doc, f, indent=2)
    f.write("\n")
PY
  echo "    wrote $2"
}
copy_example settings.json.example settings.json keep
copy_example web-search.json.example web-search.json keep
copy_example models.json.example models.json keep
copy_example approval-policy.example approval-policy.json keep
# MCP registrations (FreeCAD bridges). "keep" so a user's own servers survive;
# delete the file to re-materialise the FreeCAD defaults.
copy_example mcp.json.example mcp.json keep

# Phase 2 package configs (landed in the agent dir so they survive a repo move).
# pi-lens reads its global config from $PI_CODING_AGENT_DIR/extensions/pi-lens.json;
# hermes-memory from $PI_CODING_AGENT_DIR/hermes-memory-config.json. "keep" so a
# user's edits are never clobbered (delete the file to re-materialise defaults).
mkdir -p "$AGENT_DIR/extensions"
copy_example protokoll.json.example protokoll.json keep
copy_example pi-lens.json.example extensions/pi-lens.json keep
copy_example hermes-memory-config.json.example hermes-memory-config.json keep

# Skills: the repo's skills/ dir is the versioned source (research-workflow,
# benchmark-reproduction — ported from little-coder). Deploy it to $AGENT_DIR/skills,
# which pi auto-discovers as USER skills (pi's globalBaseDir = the agent dir). The
# settings.json "skills" array is only an enable/disable filter for auto-discovered
# dirs, NOT a path source, so this deployment is the registration step. Repo is the
# source of truth: put custom skills in skills/, not the agent dir (this refreshes it).
if [ -d "$HERE/skills" ]; then
  rm -rf "$AGENT_DIR/skills"
  cp -R "$HERE/skills" "$AGENT_DIR/skills"
  echo "    deployed skills/ -> $AGENT_DIR/skills"
fi

# URL whitelist lives under the XDG config home (approval-gate reads it there),
# NOT the agent dir. Never clobber an existing one.
WL_DIR="$CFG_HOME/pi-harness"
mkdir -p "$WL_DIR"
if [ ! -f "$WL_DIR/url-whitelist.json" ]; then
  python3 - "$HERE/settings/url-whitelist.json.example" "$WL_DIR/url-whitelist.json" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    doc = json.load(f)
doc.pop("_comment", None)
with open(sys.argv[2], "w") as f:
    json.dump(doc, f, indent=2)
    f.write("\n")
PY
  echo "    wrote $WL_DIR/url-whitelist.json"
else
  echo "    keeping existing $WL_DIR/url-whitelist.json"
fi

# ── 4. pinned community packages ───────────────────────────────────────────
PI_BIN="$HERE/node_modules/.bin/pi"
if [ ! -x "$PI_BIN" ]; then
  echo "ERROR: pi binary not found at $PI_BIN after npm install." >&2
  exit 1
fi
export PI_CODING_AGENT_DIR="$AGENT_DIR"
for spec in "${PACKAGES[@]}"; do
  echo "==> pi install $spec"
  "$PI_BIN" install "$spec" || { echo "ERROR: failed to install $spec" >&2; exit 1; }
done

# ── 5. launcher + optional quadlet ─────────────────────────────────────────
chmod +x "$HERE/launch/start-pi-harness.sh" "$HERE/install.sh"
echo "==> launcher executable: launch/start-pi-harness.sh"

if [ "$WANT_SEARXNG" = "1" ]; then
  QUADLET_DST="$CFG_HOME/containers/systemd/pi-harness-searxng.container"
  SEARXNG_CFG_DIR="$CFG_HOME/pi-harness/searxng"
  mkdir -p "$SEARXNG_CFG_DIR"
  # Generate settings.yml once, mode 600, NEVER overwritten (the secret_key
  # must stay stable across restarts). JSON format + limiter-off are required
  # for loopback web_search; without this file the quadlet's Volume mount
  # fails and the unit never starts.
  if [ ! -f "$SEARXNG_CFG_DIR/settings.yml" ]; then
    umask 077
    cat > "$SEARXNG_CFG_DIR/settings.yml" <<EOF
use_default_settings: true
server:
  secret_key: "$(openssl rand -hex 32)"
  limiter: false              # loopback single-user instance
search:
  formats: [html, json]       # the json format is what web_search dials
EOF
    echo "==> SearXNG settings generated at $SEARXNG_CFG_DIR/settings.yml (mode 600)."
  else
    echo "==> SearXNG settings already present, left untouched: $SEARXNG_CFG_DIR/settings.yml"
  fi
  install -D -m 644 "$HERE/launch/pi-harness-searxng.container" "$QUADLET_DST"
  # Cap podman's user-level network-online wait dependency at 2s. Quadlet
  # units Wants=podman-user-wait-network-online.service, whose loop never
  # succeeds here, so every cold container start used to stall the launcher
  # for the full 90s systemd default (measured 2026-12-23: 91s frozen).
  install -D -m 644 "$HERE/launch/podman-wait-network-online.override.conf" \
    "$CFG_HOME/systemd/user/podman-user-wait-network-online.service.d/override.conf"
  systemctl --user daemon-reload
  echo "==> installed quadlet: $QUADLET_DST (session-scoped; the launcher starts/stops it) + network-online wait capped at 2s"
fi

if [ "$WANT_DESKTOP" = "1" ]; then
  echo "==> --desktop: Desktop launcher + icon"
  # Icon into the user icon theme (hicolor scalable) so GTK/KDE resolve `Icon=pi-harness`.
  install -D -m 644 "$HERE/launch/icons/pi-harness.svg" \
    "$HOME/.local/share/icons/hicolor/scalable/apps/pi-harness.svg"
  gtk-update-icon-cache -f -q "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
  # .desktop entries: the repo template carries the canonical repo path; substitute
  # the actual checkout root so the entry works wherever the repo lives. Install to
  # BOTH ~/Desktop (double-clickable) and the application menu (KRunner / app launcher).
  DESKTOP_SRC="$HERE/launch/pi-harness.desktop"
  # Literal substitution via python3 — NOT sed: a checkout path containing `&`
  # (sed replacement metachar) or `|` (the delimiter) would corrupt the entry
  # (PLAN.md §11 finding 8). python3 is already a hard dependency of this script.
  for dst in "$HOME/Desktop/pi-harness.desktop" "$HOME/.local/share/applications/pi-harness.desktop"; do
    mkdir -p "$(dirname "$dst")"
    python3 - "$DESKTOP_SRC" "$dst" "$HERE" <<'PY'
import sys
src, dst, here = sys.argv[1], sys.argv[2], sys.argv[3]
with open(src) as f:
    text = f.read()
with open(dst, "w") as f:
    f.write(text.replace("/home/fred/Projects/pi-harness", here))
PY
    chmod 755 "$dst"
  done
  # Mark the ~/Desktop copy trusted/launchable (gio is the GNOME mechanism; on KDE the
  # exec bit usually suffices, but this is harmless and matches little-coder's flow).
  gio set "$HOME/Desktop/pi-harness.desktop" metadata::trusted true 2>/dev/null || \
    echo "    WARNING: could not mark ~/Desktop/pi-harness.desktop trusted — right-click it and 'Allow Launching' once." >&2
  update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
  echo "    installed: ~/Desktop/pi-harness.desktop + ~/.local/share/applications/pi-harness.desktop"
  echo "    icon:      ~/.local/share/icons/hicolor/scalable/apps/pi-harness.svg"
fi

echo
echo "==> done. Start a session with:  launch/start-pi-harness.sh"
echo "    (set LLAMACPP_API_KEY or ~/.config/strata/key for the strata provider)"
