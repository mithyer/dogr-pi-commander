#!/bin/sh
# Installs or updates `dgrm`, the start command of the commander, for the current user:
#
#   curl -fsSL https://raw.githubusercontent.com/mithyer/dogr-pi-commander/main/install.sh | sh
#
# A commit, tag or branch can be named after `sh -s --`; Dogr Desktop names a commit. The program goes into a folder of its own and
# `dgrm` becomes a link to it. Nothing else changes: no shell profile is edited, and a `dgrm` that somebody else put there is left
# alone.
#
# DGRM_HOME, DGRM_BIN and DGRM_ARCHIVE name other places for the program, the link and the download.
# TEST:install.test.ts
set -eu

# Says why nothing was installed and stops.
fail() {
  echo "dgrm was not installed: $1" >&2
  exit 1
}

# Everything runs from here, so that a download of this script that breaks off does nothing.
main() {
  ref=${1:-main}
  home=${DGRM_HOME:-"$HOME/.local/share/dogr-pi-commander"}
  bin=${DGRM_BIN:-"$HOME/.local/bin"}
  archive=${DGRM_ARCHIVE:-"https://codeload.github.com/mithyer/dogr-pi-commander/tar.gz/$ref"}
  link=$bin/dgrm

  case $ref in *[!A-Za-z0-9._-]*) fail "\"$ref\" is not the name of a commit, tag or branch." ;; esac
  for tool in node npm curl tar; do
    command -v "$tool" >/dev/null 2>&1 || fail "$tool is needed and is not on the PATH. pi's installer brings node and npm."
  done
  node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)' ||
    fail "Node.js 22.19.0 or newer is needed, but $(command -v node) is $(node --version)."
  if [ -e "$link" ] || [ -L "$link" ]; then
    [ "$(readlink "$link" || true)" = "$home/bin/dgrm.js" ] || fail "$link is something else. Move it away first."
  fi
  if [ -e "$home" ] && [ ! -f "$home/bin/dgrm.js" ]; then fail "$home exists and holds something else."; fi

  mkdir -p "$(dirname "$home")" "$bin"
  # Built beside the present installation, which stays until the new one is complete.
  new=$(mktemp -d "$home.new.XXXXXX")
  old=$home.old.$$
  trap 'rm -rf "$new" "$new.tar.gz"' EXIT
  curl -fsSL "$archive" -o "$new.tar.gz" || fail "the download of $archive failed."
  tar -xzf "$new.tar.gz" -C "$new" --strip-components 1
  (cd "$new" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund) || fail "npm could not install the packages."
  chmod 755 "$new" "$new/bin/dgrm.js" "$new/bin/dgrm-agy.ts"
  node "$new/bin/dgrm.js" --help >/dev/null || fail "the downloaded program does not start."

  if [ -e "$home" ]; then mv "$home" "$old"; fi
  mv "$new" "$home"
  rm -rf "$old"
  ln -sfn "$home/bin/dgrm.js" "$link"

  echo "dgrm is installed in $home, as $link."
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) echo "$bin is not on the PATH. Add it in the profile of your login shell, for example ~/.zprofile." ;;
  esac
}

main "$@"
