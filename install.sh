#!/bin/sh
# Installs or updates `dgrm`, the start command of the commander, for the current user:
#
#   curl -fsSL https://raw.githubusercontent.com/mithyer/dogr-pi-commander/main/install.sh | sh
#
# It takes the newest version tag. Another tag, a commit or a branch can be named after `sh -s --`; Dogr Desktop names the tag it
# found, and versions before 2026-12-26 a commit. Every version gets a folder of its own, the link
# `current` beside them names the newest, and `dgrm` leads through it. So an update does not touch the files of a commander that runs;
# `dgrm` removes older versions once nobody uses them, except the one to go back to. Nothing else changes: no shell profile is edited, and a `dgrm` that somebody
# else put there is left alone.
#
# DGRM_HOME, DGRM_BIN and DGRM_ARCHIVE name other places for the program, the link and the download.
# TEST:install.test.ts
set -eu

# Says why nothing was installed and stops.
fail() {
  echo "dgrm was not installed: $1" >&2
  exit 1
}

# Tells whether a process still uses the version in this folder: each leaves a file named after its id in `users`.
in_use() {
  for user in "$1"/users/*; do
    # Without any file the pattern itself is what comes here.
    [ -e "$user" ] || continue
    if kill -0 "${user##*/}" 2>/dev/null; then return 0; fi
  done
  return 1
}

# Everything runs from here, so that a download of this script that breaks off does nothing.
main() {
  ref=${1:-}
  home=${DGRM_HOME:-"$HOME/.local/share/dogr-pi-commander"}
  bin=${DGRM_BIN:-"$HOME/.local/bin"}
  link=$bin/dgrm
  program=$home/current/bin/dgrm.js

  case $ref in *[!A-Za-z0-9._-]*) fail "\"$ref\" is not the name of a commit, tag or branch." ;; esac
  for tool in node npm curl tar; do
    command -v "$tool" >/dev/null 2>&1 || fail "$tool is needed and is not on the PATH. pi's installer brings node and npm."
  done
  node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 19) ? 0 : 1)' ||
    fail "Node.js 22.19.0 or newer is needed, but $(command -v node) is $(node --version)."
  if [ -z "$ref" ]; then
    # The list git itself asks for; src/update.ts reads it the same way. Only v1.2.3 counts.
    refs=$(curl -fsSL "https://github.com/mithyer/dogr-pi-commander/info/refs?service=git-upload-pack" | tr -d '\000') || fail "the list of versions cannot be read."
    ref=$(printf '%s\n' "$refs" | sed -n 's|.* refs/tags/v\([0-9]*\.[0-9]*\.[0-9]*\)$|\1|p' | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
    [ -n "$ref" ] || fail "no published version was found."
    ref=v$ref
  fi
  archive=${DGRM_ARCHIVE:-"https://codeload.github.com/mithyer/dogr-pi-commander/tar.gz/$ref"}
  # Version 0.1.0 lay in the folder itself. Its files stay, because a commander may still run from them.
  if [ -e "$link" ] || [ -L "$link" ]; then
    case $(readlink "$link" || true) in
      "$program" | "$home/bin/dgrm.js") ;;
      *) fail "$link is something else. Move it away first." ;;
    esac
  fi
  if [ -e "$home" ] && [ ! -L "$home/current" ] && [ ! -f "$home/bin/dgrm.js" ]; then fail "$home exists and holds something else."; fi

  mkdir -p "$home" "$bin"
  # Built beside the present versions, which stay as they are until the new one is complete.
  new=$(mktemp -d "$home/new.XXXXXX")
  old=$new.old
  # The folder itself goes again when the first installation fails; rmdir leaves one that holds something.
  trap 'rm -rf "$new" "$new.tar.gz"; rmdir "$home" 2>/dev/null || true' EXIT
  curl -fsSL "$archive" -o "$new.tar.gz" || fail "the download of $archive failed."
  tar -xzf "$new.tar.gz" -C "$new" --strip-components 1
  (cd "$new" && npm ci --omit=dev --ignore-scripts --no-audit --no-fund) || fail "npm could not install the packages."
  chmod 755 "$new" "$new/bin/dgrm.js" "$new/bin/dgrm-agy.ts"
  node "$new/bin/dgrm.js" --help >/dev/null || fail "the downloaded program does not start."
  version=$(node "$new/bin/dgrm.js" --version) || fail "the downloaded program does not tell its version."
  version=${version#dgrm }
  # It becomes the name of a folder.
  case $version in "" | .* | *[!0-9.]*) fail "\"$version\" is not a version." ;; esac

  # The same version once more, for example to repair it. A commander or an agent that runs from its folder keeps its files, so then the
  # new copy goes beside it. `dgrm` compares only the three numbers and removes the copies with the version.
  name=$version
  again=1
  while in_use "$home/$name"; do
    again=$((again + 1))
    name=$version-$again
  done
  if [ -e "$home/$name" ]; then
    # Who begins to use it at this moment has to stay known.
    mv "$home/$name" "$old"
    if [ -d "$old/users" ]; then mv "$old/users" "$new/users"; fi
  fi
  mv "$new" "$home/$name"
  rm -rf "$old"
  ln -sfn "$name" "$home/current"
  ln -sfn "$program" "$link"

  echo "dgrm $version is installed in $home, as $link."
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) echo "$bin is not on the PATH. Add it in the profile of your login shell, for example ~/.zprofile." ;;
  esac
}

main "$@"
