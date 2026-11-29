#!/usr/bin/env bash
# Download CipherChat into a new folder in the current directory and start it.
# The folder is cipherchat, or cipherchat-2, cipherchat-3, and so on.
# An existing folder is never reused, overwritten, or deleted.
if [ -z "${BASH_VERSION:-}" ]; then
  echo "CipherChat: this installer requires bash." >&2
  exit 1
fi
set -euo pipefail

REF="${CIPHERCHAT_REF:-main}"
WORK=""

die() {
  echo "CipherChat: $*" >&2
  exit 1
}

[[ "$REF" =~ ^[A-Za-z0-9._/-]+$ && "$REF" != *..* ]] || die "CIPHERCHAT_REF must be a branch or tag name."

pkg_manager() {
  if command -v apt-get >/dev/null 2>&1; then echo apt
  elif command -v dnf >/dev/null 2>&1; then echo dnf
  elif command -v yum >/dev/null 2>&1; then echo yum
  elif command -v pacman >/dev/null 2>&1; then echo pacman
  elif command -v zypper >/dev/null 2>&1; then echo zypper
  elif command -v apk >/dev/null 2>&1; then echo apk
  else return 1
  fi
}

can_elevate() {
  [[ "$(id -u)" -eq 0 ]] && return 0
  command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1
}

as_root() {
  if [[ "$(id -u)" -eq 0 ]]; then
    "$@"
  else
    sudo -n "$@"
  fi
}

explain_packages() {
  local manager=$1
  shift
  echo "CipherChat: this computer is missing: $*" >&2
  case "$manager" in
    apt) echo "CipherChat: run: sudo apt-get update && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y $*" >&2 ;;
    dnf) echo "CipherChat: run: sudo dnf install -y $*" >&2 ;;
    yum) echo "CipherChat: run: sudo yum install -y $*" >&2 ;;
    pacman) echo "CipherChat: run: sudo pacman -Sy --noconfirm $*" >&2 ;;
    zypper) echo "CipherChat: run: sudo zypper --non-interactive install $*" >&2 ;;
    apk) echo "CipherChat: run: sudo apk add $*" >&2 ;;
    "") echo "CipherChat: install those packages, then run this command again. macOS already includes curl and tar." >&2 ;;
  esac
  if [[ -n "$manager" ]]; then
    echo "CipherChat: an administrator password is required. Then run this command again." >&2
  fi
  exit 1
}

install_packages() {
  local manager=$1
  shift
  local -a pkgs=("$@")
  [[ ${#pkgs[@]} -gt 0 ]] || return 0
  can_elevate || explain_packages "$manager" "${pkgs[*]}"
  echo "CipherChat: installing required packages: ${pkgs[*]}"
  case "$manager" in
    apt)
      as_root apt-get update
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${pkgs[@]}"
      ;;
    dnf) as_root dnf install -y "${pkgs[@]}" ;;
    yum) as_root yum install -y "${pkgs[@]}" ;;
    pacman) as_root pacman -Sy --noconfirm "${pkgs[@]}" ;;
    zypper) as_root zypper --non-interactive install "${pkgs[@]}" ;;
    apk) as_root apk add --no-cache "${pkgs[@]}" ;;
    *) explain_packages "" "${pkgs[*]}" ;;
  esac
}

have_downloader() {
  command -v curl >/dev/null 2>&1 || command -v wget >/dev/null 2>&1
}

ensure_downloader() {
  have_downloader && return 0
  local manager
  manager="$(pkg_manager || true)"
  if [[ -z "$manager" ]]; then
    explain_packages "" "curl"
  fi
  local pkg=curl
  [[ "$manager" == "apk" ]] && pkg=curl
  install_packages "$manager" "$pkg" ca-certificates
  have_downloader || die "curl or wget is still missing."
}

fetch_to() {
  local url=$1 dest=$2
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 5 --retry-delay 2 -o "$dest" "$url"
  else
    wget -q -O "$dest" "$url"
  fi
}

ensure_extract_tools() {
  if command -v tar >/dev/null 2>&1 && command -v gzip >/dev/null 2>&1; then
    return 0
  fi
  if command -v unzip >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then
    return 0
  fi
  local manager
  manager="$(pkg_manager || true)"
  if [[ -z "$manager" ]]; then
    explain_packages "" "tar gzip"
  fi
  install_packages "$manager" tar gzip
  command -v tar >/dev/null 2>&1 && command -v gzip >/dev/null 2>&1 || die "tar and gzip are still missing."
}

choose_dest() {
  local n=1 name dest
  while ((n <= 1000)); do
    if ((n == 1)); then
      name="cipherchat"
    else
      name="cipherchat-${n}"
    fi
    dest="${PWD}/${name}"
    if [[ ! -e "$dest" ]]; then
      if mkdir "$dest" 2>/dev/null; then
        printf '%s\n' "$dest"
        return 0
      fi
    fi
    n=$((n + 1))
  done
  die "cipherchat through cipherchat-1000 already exist in ${PWD}."
}

cleanup_work() {
  if [[ -n "${WORK:-}" && -d "$WORK" ]]; then
    rm -rf "$WORK"
  fi
}
trap cleanup_work EXIT

ensure_downloader
ensure_extract_tools

WORK="$(mktemp -d "${TMPDIR:-/tmp}/cipherchat-install.XXXXXX")"
archive=""
url=""
if command -v tar >/dev/null 2>&1 && command -v gzip >/dev/null 2>&1; then
  archive="tar"
  url="https://codeload.github.com/ZeroTheGOAT/cipherchat/tar.gz/refs/heads/${REF}"
else
  archive="zip"
  url="https://codeload.github.com/ZeroTheGOAT/cipherchat/zip/refs/heads/${REF}"
fi

echo "CipherChat: downloading ${REF}…"
if ! fetch_to "$url" "$WORK/archive"; then
  manager="$(pkg_manager || true)"
  if [[ -n "$manager" ]]; then
    echo "CipherChat: the download failed. Installing CA certificates and trying again…" >&2
    install_packages "$manager" ca-certificates || true
  fi
  fetch_to "$url" "$WORK/archive" || die "could not download ${url}. Check the network connection."
fi

if [[ "$archive" == "tar" ]]; then
  tar -xzf "$WORK/archive" -C "$WORK"
else
  if command -v unzip >/dev/null 2>&1; then
    unzip -q "$WORK/archive" -d "$WORK"
  else
    python3 -c 'import sys, zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])' "$WORK/archive" "$WORK"
  fi
fi

found=""
for candidate in "$WORK"/*; do
  if [[ -d "$candidate" && -f "$candidate/setup.sh" ]]; then
    found="$candidate"
    break
  fi
done
[[ -n "$found" ]] || die "the downloaded archive did not contain setup.sh."

dest="$(choose_dest)"
shopt -s dotglob nullglob
contents=("$found"/*)
shopt -u dotglob
[[ ${#contents[@]} -gt 0 ]] || die "the downloaded archive was empty."
mv "${contents[@]}" "$dest/"
shopt -u nullglob
chmod +x "$dest/setup.sh"

echo "CipherChat: installed in ${dest}"
cleanup_work
WORK=""
cd "$dest"
exec bash ./setup.sh
