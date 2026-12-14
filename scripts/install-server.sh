#!/usr/bin/env bash
# Install the server-side `orca-skill` CLI from this checkout into
# ~/.orca-skill-library/bin/orca-skill (or $ORCA_SKILL_LIBRARY/bin/orca-skill).
#
# Usage:
#   bash scripts/install-server.sh            # copy cli/orca-skill.mjs (recommended)
#   bash scripts/install-server.sh --link     # symlink to the checkout (development)
#   bash scripts/install-server.sh --uninstall
#
# Only <lib>/bin/orca-skill is ever written or removed. Nothing under
# <lib>/skills/ is touched.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd -P)"
CLI_SRC="$REPO_ROOT/cli/orca-skill.mjs"

MODE="copy"
UNINSTALL=0

usage() {
  cat <<'EOF'
Usage: bash scripts/install-server.sh [--link | --uninstall] [-h]

Installs the orca-skill CLI into <library>/bin/orca-skill and smoke-tests it.

Options:
  --link        Symlink to cli/orca-skill.mjs in this checkout instead of copying
                (for development; edits in the checkout take effect immediately).
  --uninstall   Remove <library>/bin/orca-skill only. Skills are never removed.
  -h, --help    Show this help.

Library directory: $ORCA_SKILL_LIBRARY, default ~/.orca-skill-library.
EOF
}

die() {
  echo "error: $*" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --link) MODE="link" ;;
    --uninstall) UNINSTALL=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    --)
      shift
      break
      ;;
    *)
      die "unknown argument: $1 (see --help)"
      ;;
  esac
  shift
done

if [ $# -gt 0 ]; then
  die "unexpected argument: $1 (see --help)"
fi

# Resolve the library directory, expanding a leading ~ or ~/.
LIB="${ORCA_SKILL_LIBRARY:-$HOME/.orca-skill-library}"
case "$LIB" in
  "~") LIB="$HOME" ;;
  "~/"*) LIB="$HOME/${LIB#\~/}" ;;
esac
[ -n "$LIB" ] || die "the library directory is empty (check ORCA_SKILL_LIBRARY)"

BIN_DIR="$LIB/bin"
TARGET="$BIN_DIR/orca-skill"

check_node() {
  if ! command -v node >/dev/null 2>&1; then
    die "Node.js was not found on PATH. Install Node.js 20 or newer (this server ships with Node 24) and retry."
  fi
  local version major
  version="$(node --version 2>/dev/null || true)"
  major="${version#v}"
  major="${major%%.*}"
  case "$major" in
    '' | *[!0-9]*)
      die "could not read the Node.js version from 'node --version' (got: '${version:-<empty>}'). Node.js 20 or newer is required."
      ;;
  esac
  if [ "$major" -lt 20 ]; then
    die "Node.js 20 or newer is required, but node is ${version}. Upgrade Node.js and retry."
  fi
}

# Refuse to replace a real directory, and report the state clearly.
assert_replaceable() {
  if [ -d "$TARGET" ] && [ ! -L "$TARGET" ]; then
    die "$TARGET is a directory; refusing to replace it. Move it away and retry."
  fi
}

if [ "$UNINSTALL" -eq 1 ]; then
  if [ -d "$TARGET" ] && [ ! -L "$TARGET" ]; then
    die "$TARGET is a directory; refusing to remove it. Remove it yourself if it is really obsolete."
  fi
  if [ -L "$TARGET" ] || [ -f "$TARGET" ]; then
    rm -f -- "$TARGET"
    echo "Removed $TARGET"
  else
    echo "Nothing to remove: $TARGET is not installed."
  fi
  echo "Skills under $LIB/skills were left untouched."
  exit 0
fi

[ -f "$CLI_SRC" ] || die "missing $CLI_SRC. Run this script from a checkout of this repository (bash scripts/install-server.sh)."

check_node
assert_replaceable

mkdir -p -- "$BIN_DIR" "$LIB/skills"

# Canonicalise the library path after creating it so printed paths are stable.
LIB="$(cd -- "$LIB" && pwd -P)"
BIN_DIR="$LIB/bin"
TARGET="$BIN_DIR/orca-skill"

# Replace whatever is currently there: a development symlink, an older copy, etc.
if [ -L "$TARGET" ] || [ -f "$TARGET" ]; then
  rm -f -- "$TARGET"
fi

if [ "$MODE" = "link" ]; then
  ln -s -- "$CLI_SRC" "$TARGET"
else
  cp -- "$CLI_SRC" "$TARGET"
  chmod 0755 "$TARGET"
fi

echo "Library:   $LIB"
if [ "$MODE" = "link" ]; then
  echo "Linked:    $TARGET -> $CLI_SRC"
else
  echo "Installed: $TARGET"
fi

# Smoke check: the CLI must start, resolve its shebang and print usage.
if "$TARGET" --help >/dev/null 2>&1; then
  echo "Smoke check: ok ($("$TARGET" --version 2>/dev/null || echo 'version unknown'))"
else
  die "$TARGET was installed but '--help' failed. Check the shebang and that Node.js 20+ runs it."
fi
