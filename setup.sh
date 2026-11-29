#!/usr/bin/env bash
# Install CipherChat's dependencies if needed, build the client, and start the
# relay. Safe to run again: a suitable Node.js is left in place, and the
# download, npm ci, and production build are skipped when they are already current.
if [ -z "${BASH_VERSION:-}" ]; then
  echo "CipherChat: this script requires bash. Run: ./setup.sh" >&2
  exit 1
fi
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NODE_DIST_INDEX="https://nodejs.org/dist/latest-v22.x"
GLIBC_REQUIRED="2.28"
DOWNLOAD_DIR=""
SERVER_PID=""

die() {
  echo "CipherChat: $*" >&2
  exit 1
}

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

distro_pkg() {
  local manager=$1 logical=$2
  case "${manager}:${logical}" in
    apt:stdcpp) echo libstdc++6 ;;
    dnf:stdcpp | yum:stdcpp | apk:stdcpp) echo libstdc++ ;;
    pacman:stdcpp) echo gcc-libs ;;
    zypper:stdcpp) echo libstdc++6 ;;
    *:ca) echo ca-certificates ;;
    *) echo "$logical" ;;
  esac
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

libstdcpp_ok() {
  [[ "$(uname -s)" != "Linux" ]] && return 0
  shopt -s nullglob
  local matches=(/usr/lib/libstdc++.so.6 /usr/lib64/libstdc++.so.6 /lib/libstdc++.so.6 /lib64/libstdc++.so.6 /usr/lib/*/libstdc++.so.6 /lib/*/libstdc++.so.6)
  shopt -u nullglob
  [[ ${#matches[@]} -gt 0 ]] && return 0
  command -v ldconfig >/dev/null 2>&1 && ldconfig -p 2>/dev/null | grep -q 'libstdc++\.so\.6'
}

ca_certs_ok() {
  [[ "$(uname -s)" == "Darwin" ]] && return 0
  [[ -s /etc/ssl/certs/ca-certificates.crt || -s /etc/pki/tls/certs/ca-bundle.crt || -s /etc/ssl/cert.pem ]]
}

missing_os_pieces() {
  MISSING_OS=()
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    MISSING_OS+=(curl)
  fi
  command -v tar >/dev/null 2>&1 || MISSING_OS+=(tar)
  command -v gzip >/dev/null 2>&1 || MISSING_OS+=(gzip)
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1 && ! command -v openssl >/dev/null 2>&1; then
    MISSING_OS+=(coreutils)
  fi
  ca_certs_ok || MISSING_OS+=(ca)
  libstdcpp_ok || MISSING_OS+=(stdcpp)
}

ensure_os_packages() {
  missing_os_pieces
  [[ ${#MISSING_OS[@]} -eq 0 ]] && return 0
  local manager=""
  manager="$(pkg_manager || true)"
  local -a pkgs=()
  local item
  if [[ -n "$manager" ]]; then
    for item in "${MISSING_OS[@]}"; do
      pkgs+=("$(distro_pkg "$manager" "$item")")
    done
  fi
  if [[ -z "$manager" ]] || ! can_elevate; then
    echo "CipherChat: this computer is missing: ${MISSING_OS[*]}" >&2
    if [[ -n "$manager" ]]; then
      case "$manager" in
        apt) echo "CipherChat: run: sudo apt-get update && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y ${pkgs[*]}" >&2 ;;
        dnf) echo "CipherChat: run: sudo dnf install -y ${pkgs[*]}" >&2 ;;
        yum) echo "CipherChat: run: sudo yum install -y ${pkgs[*]}" >&2 ;;
        pacman) echo "CipherChat: run: sudo pacman -Sy --noconfirm ${pkgs[*]}" >&2 ;;
        zypper) echo "CipherChat: run: sudo zypper --non-interactive install ${pkgs[*]}" >&2 ;;
        apk) echo "CipherChat: run: sudo apk add ${pkgs[*]}" >&2 ;;
      esac
      echo "CipherChat: an administrator password is required. Then run this command again." >&2
    else
      echo "CipherChat: install those packages with the system package manager, then run this command again. macOS already includes curl, tar, gzip, and shasum." >&2
    fi
    exit 1
  fi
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
  esac
  missing_os_pieces
  [[ ${#MISSING_OS[@]} -eq 0 ]] || die "these are still missing after the package install: ${MISSING_OS[*]}"
}

# Postgres refuses to run as root. embedded-postgres can switch to an OS
# account named postgres when one exists. A normal user account does not need it.
ensure_postgres_os_user() {
  [[ "$(id -u)" -eq 0 ]] || return 0
  if [[ "$ROOT" == /root || "$ROOT" == /root/* ]]; then
    die "/root is private, so embedded PostgreSQL cannot run there when the installer is root. Run the installer as a normal user, or choose a folder outside /root."
  fi
  if id -u postgres >/dev/null 2>&1; then
    return 0
  fi
  echo "CipherChat: creating a postgres system account so embedded PostgreSQL can start when the installer runs as root."
  if ! id -g postgres >/dev/null 2>&1; then
    if command -v groupadd >/dev/null 2>&1; then
      groupadd --system postgres 2>/dev/null || groupadd postgres
    else
      die "groupadd is missing, so the postgres account cannot be created. Install the passwd package (sudo apt-get install passwd) and run this command again."
    fi
  fi
  local shell="/usr/sbin/nologin"
  [[ -x "$shell" ]] || shell="/bin/false"
  if command -v useradd >/dev/null 2>&1; then
    useradd --system --gid postgres --home-dir /nonexistent --no-create-home --shell "$shell" postgres 2>/dev/null \
      || useradd -g postgres -M -s "$shell" postgres
  else
    die "useradd is missing, so the postgres account cannot be created. Install the passwd package (sudo apt-get install passwd) and run this command again."
  fi
  id -u postgres >/dev/null 2>&1 || die "could not create the postgres system account."
}

version_ge() {
  # True when $1 >= $2. Compares up to three numeric dot-separated fields.
  local a=${1#v} b=${2#v}
  local -a aa bb
  local IFS=.
  read -r -a aa <<<"$a"
  read -r -a bb <<<"$b"
  local i av bv
  for ((i = 0; i < 3; i++)); do
    av=${aa[i]:-0}
    bv=${bb[i]:-0}
    av=${av%%[^0-9]*}
    bv=${bv%%[^0-9]*}
    av=${av:-0}
    bv=${bv:-0}
    if ((10#$av > 10#$bv)); then
      return 0
    fi
    if ((10#$av < 10#$bv)); then
      return 1
    fi
  done
  return 0
}

node_satisfies() {
  # package.json engines: ^22.13.0 || ^24.0.0 || >=26.0.0
  local ver=${1#v}
  local major rest minor
  major=${ver%%.*}
  major=${major%%[^0-9]*}
  rest=${ver#*.}
  if [[ "$rest" == "$ver" ]]; then
    minor=0
  else
    minor=${rest%%.*}
    minor=${minor%%[^0-9]*}
  fi
  major=${major:-0}
  minor=${minor:-0}
  if [[ "$major" == "22" ]] && ((minor >= 13)); then
    return 0
  fi
  if [[ "$major" == "24" ]]; then
    return 0
  fi
  if ((major >= 26)); then
    return 0
  fi
  return 1
}

node_requirement_text() {
  echo "Node.js 22.13 or later in the 22 line, 24.x, or 26 or later"
}

resolve_link() {
  local target=$1 dir
  while [[ -L "$target" ]]; do
    dir="$(cd "$(dirname "$target")" && pwd)"
    target="$(readlink "$target")"
    if [[ "$target" != /* ]]; then
      target="$dir/$target"
    fi
  done
  echo "$target"
}

node_cache_dir() {
  if [[ -n "${CIPHERCHAT_NODE_CACHE:-}" ]]; then
    echo "$CIPHERCHAT_NODE_CACHE"
  else
    echo "${XDG_DATA_HOME:-$HOME/.local/share}/cipherchat/node"
  fi
}

host_node_arch() {
  local os arch
  os="$(uname -s)"
  arch="$(uname -m)"
  case "$os" in
    Linux)
      case "$arch" in
        x86_64) echo "linux-x64" ;;
        aarch64 | arm64) echo "linux-arm64" ;;
        armv7l) echo "linux-armv7l" ;;
        ppc64le) echo "linux-ppc64le" ;;
        *) return 1 ;;
      esac
      ;;
    Darwin)
      case "$arch" in
        x86_64) echo "darwin-x64" ;;
        arm64) echo "darwin-arm64" ;;
        *) return 1 ;;
      esac
      ;;
    *)
      return 1
      ;;
  esac
}

glibc_version() {
  ldd --version 2>&1 | head -n 1 | grep -oE '[0-9]+\.[0-9]+' | head -n 1
}

require_glibc() {
  [[ "$(uname -s)" == "Linux" ]] || return 0
  if ldd --version 2>&1 | head -n 1 | grep -qi musl; then
    die "this system uses musl (for example Alpine). Official Node.js builds need glibc ${GLIBC_REQUIRED} or newer. Install $(node_requirement_text) with your package manager, then run ./setup.sh again."
  fi
  local have
  have="$(glibc_version || true)"
  if [[ -z "$have" ]]; then
    echo "CipherChat: could not read the glibc version. Official Node.js builds need glibc ${GLIBC_REQUIRED} or newer." >&2
    return 0
  fi
  if ! version_ge "$have" "$GLIBC_REQUIRED"; then
    die "official Node.js builds need glibc ${GLIBC_REQUIRED} or newer. This system has glibc ${have}. Install $(node_requirement_text) from your distribution, then run ./setup.sh again."
  fi
}

file_sha256() {
  local file=$1
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$file" | awk '{print $NF}'
  else
    return 1
  fi
}

require_download_tools() {
  if ! command -v curl >/dev/null 2>&1 && ! command -v wget >/dev/null 2>&1; then
    die "curl or wget is required to download Node.js. Install one, then run ./setup.sh again. Debian/Ubuntu: sudo apt-get install curl ca-certificates. Fedora: sudo dnf install curl ca-certificates. macOS includes curl."
  fi
  if ! command -v tar >/dev/null 2>&1 || ! command -v gzip >/dev/null 2>&1; then
    die "tar and gzip are required to unpack Node.js. Install them, then run ./setup.sh again. Debian/Ubuntu: sudo apt-get install tar gzip."
  fi
  if ! command -v sha256sum >/dev/null 2>&1 && ! command -v shasum >/dev/null 2>&1 && ! command -v openssl >/dev/null 2>&1; then
    die "sha256sum, shasum, or openssl is required to verify the Node.js download. Debian/Ubuntu: sudo apt-get install coreutils. macOS includes shasum."
  fi
}

fetch_url() {
  local url=$1 dest=$2
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 5 --retry-delay 2 -o "$dest" "$url" || die "could not download ${url}. Check the network connection and that CA certificates are installed."
  else
    wget -q -O "$dest" "$url" || die "could not download ${url}. Check the network connection and that CA certificates are installed."
  fi
}

asset_from_sums() {
  local sums=$1 arch=$2
  local line count
  line="$(grep -E "[[:space:]]node-v[0-9]+\.[0-9]+\.[0-9]+-${arch}\.tar\.gz$" "$sums" || true)"
  line="${line//$'\r'/}"
  if [[ -z "$line" ]]; then
    return 1
  fi
  count="$(printf '%s\n' "$line" | grep -c . || true)"
  [[ "$count" == "1" ]] || return 1
  ASSET_SHA="${line%%[[:space:]]*}"
  ASSET_NAME="${line##*[[:space:]]}"
  ASSET_NAME="${ASSET_NAME#\*}"
  ASSET_SHA="$(printf '%s' "$ASSET_SHA" | tr '[:upper:]' '[:lower:]')"
  [[ "$ASSET_SHA" =~ ^[a-f0-9]{64}$ ]] || return 1
  [[ "$ASSET_NAME" =~ ^node-v[0-9]+\.[0-9]+\.[0-9]+-[A-Za-z0-9_-]+\.tar\.gz$ ]] || return 1
}

pick_cached_node() {
  local cache=$1 arch=$2
  local candidate best="" best_ver="" ver
  shopt -s nullglob
  for candidate in "$cache"/node-v*-"${arch}"/bin/node; do
    [[ -x "$candidate" ]] || continue
    ver="$("$candidate" -p "process.versions.node" 2>/dev/null || true)"
    [[ -n "$ver" ]] || continue
    node_satisfies "$ver" || continue
    if [[ -z "$best_ver" ]] || version_ge "$ver" "$best_ver"; then
      best="$candidate"
      best_ver="$ver"
    fi
  done
  shopt -u nullglob
  [[ -n "$best" ]] || return 1
  printf '%s\n' "$best"
}

npm_beside_node() {
  local node_bin=$1 resolved dir
  resolved="$(resolve_link "$node_bin")"
  dir="$(dirname "$resolved")"
  if [[ -x "$dir/npm" ]]; then
    echo "$dir/npm"
    return 0
  fi
  if command -v npm >/dev/null 2>&1; then
    command -v npm
    return 0
  fi
  return 1
}

download_node() {
  local arch=$1
  local cache work sums dest extracted
  require_glibc
  require_download_tools
  cache="$(node_cache_dir)"
  mkdir -p "$cache"
  work="$(mktemp -d "${cache}/download.XXXXXX")"
  DOWNLOAD_DIR="$work"
  sums="$work/SHASUMS256.txt"
  echo "CipherChat: downloading Node.js 22 for ${arch}…" >&2
  fetch_url "${NODE_DIST_INDEX}/SHASUMS256.txt" "$sums"
  asset_from_sums "$sums" "$arch" || die "could not find a Node.js 22 archive for ${arch} in the published checksum list."
  fetch_url "${NODE_DIST_INDEX}/${ASSET_NAME}" "$work/$ASSET_NAME"
  local actual
  actual="$(file_sha256 "$work/$ASSET_NAME" | tr '[:upper:]' '[:lower:]')"
  [[ "$actual" == "$ASSET_SHA" ]] || die "Node.js checksum did not match SHASUMS256.txt. The download was discarded."
  tar -xzf "$work/$ASSET_NAME" -C "$work"
  extracted=""
  local candidate
  for candidate in "$work"/node-v*; do
    if [[ -d "$candidate" && -x "$candidate/bin/node" ]]; then
      extracted="$candidate"
      break
    fi
  done
  [[ -n "$extracted" ]] || die "the Node.js archive did not contain a node binary."
  dest="$cache/$(basename "$extracted")"
  rm -rf "$dest"
  mv "$extracted" "$dest"
  rm -rf "$work"
  DOWNLOAD_DIR=""
  if ! "$dest/bin/node" -e "process.exit(0)"; then
    die "the downloaded Node.js binary did not start. On Linux, official builds need glibc ${GLIBC_REQUIRED} or newer."
  fi
  node_satisfies "$("$dest/bin/node" -p "process.versions.node")" || die "the downloaded Node.js is older than 22.13."
  echo "$dest/bin/node"
}

ensure_node() {
  local existing="" major_text reason=""
  if command -v node >/dev/null 2>&1; then
    existing="$(command -v node)"
    major_text="$("$existing" -p "process.versions.node" 2>/dev/null || true)"
    if [[ -n "$major_text" ]] && node_satisfies "$major_text" && npm_beside_node "$existing" >/dev/null; then
      echo "$existing"
      return 0
    fi
    if [[ -z "$major_text" ]]; then
      reason="The node command on PATH did not start."
    elif ! node_satisfies "$major_text"; then
      reason="Node.js on PATH is v${major_text}, which does not meet the requirement ($(node_requirement_text))."
    else
      reason="Node.js v${major_text} is on PATH, but npm was not found next to it or on PATH."
    fi
    echo "CipherChat: ${reason} A private Node.js 22 will be used. The existing install is unchanged." >&2
  else
    echo "CipherChat: Node.js was not found on PATH." >&2
  fi

  local arch cache cached
  arch="$(host_node_arch)" || die "this system ($(uname -s) $(uname -m)) has no official Node.js build the setup script can install. Install $(node_requirement_text), then run ./setup.sh again."
  cache="$(node_cache_dir)"
  mkdir -p "$cache"
  if cached="$(pick_cached_node "$cache" "$arch")"; then
    echo "$cached"
    return 0
  fi
  download_node "$arch"
}

use_node() {
  local node_bin=$1
  local node_dir
  # Official tarballs keep a working npm symlink in the same directory as node.
  # Do not resolve that symlink onto PATH: its directory also contains npm's
  # Windows shell shim, which cannot find this layout.
  node_dir="$(dirname "$(resolve_link "$node_bin")")"
  export PATH="${node_dir}:${PATH}"
  hash -r || true
  if [[ ! -x "${node_dir}/npm" ]] && ! command -v npm >/dev/null 2>&1; then
    die "npm was not found next to ${node_bin}."
  fi
  command -v npm >/dev/null 2>&1 || die "npm is not on PATH after selecting Node.js."
  echo "CipherChat: using Node $("$node_bin" -v) (${node_bin})"
}

deps_ready() {
  [[ -f "$ROOT/node_modules/tsx/dist/cli.mjs" ]] || return 1
  { [[ -d "$ROOT/node_modules/vite" ]] || [[ -d "$ROOT/client/node_modules/vite" ]]; } || return 1
  { [[ -d "$ROOT/node_modules/embedded-postgres" ]] || [[ -d "$ROOT/server/node_modules/embedded-postgres" ]]; } || return 1
  { [[ -d "$ROOT/node_modules/argon2" ]] || [[ -d "$ROOT/server/node_modules/argon2" ]]; } || return 1
  return 0
}

lockfiles_match() {
  local stamp="$ROOT/node_modules/.package-lock.json"
  [[ -f "$stamp" && -f "$ROOT/package-lock.json" ]] || return 1
  # npm writes this stamp without other platforms' optional packages, so it is
  # not a byte-for-byte copy of package-lock.json. A newer lockfile means reinstall.
  [[ "$ROOT/package-lock.json" -nt "$stamp" ]] && return 1
  return 0
}

manifests_newer_than_stamp() {
  local stamp="$ROOT/node_modules/.package-lock.json"
  [[ -f "$stamp" ]] || return 0
  local f
  for f in "$ROOT/package.json" "$ROOT/client/package.json" "$ROOT/server/package.json" "$ROOT/shared/package.json"; do
    [[ -f "$f" && "$f" -nt "$stamp" ]] && return 0
  done
  return 1
}

needs_install() {
  deps_ready || return 0
  lockfiles_match || return 0
  manifests_newer_than_stamp
}

dist_is_build() {
  [[ -f "$1" ]] || return 1
  grep -q '/assets/' "$1"
}

needs_build() {
  local dist="$ROOT/client/dist/index.html"
  dist_is_build "$dist" || return 0
  local f newer
  for f in \
    "$ROOT/package.json" \
    "$ROOT/package-lock.json" \
    "$ROOT/client/package.json" \
    "$ROOT/client/index.html" \
    "$ROOT/client/vite.config.ts" \
    "$ROOT/client/tsconfig.json" \
    "$ROOT/shared/package.json"
  do
    [[ -f "$f" && "$f" -nt "$dist" ]] && return 0
  done
  newer="$(find "$ROOT/client/src" "$ROOT/shared/src" -type f -newer "$dist" 2>/dev/null | head -n 1 || true)"
  [[ -n "$newer" ]]
}

run_npm() {
  env -u NODE_ENV -u NPM_CONFIG_PRODUCTION -u npm_config_production npm "$@"
}

require_port_number() {
  local value=$1 name=$2
  if [[ ! "$value" =~ ^[0-9]+$ ]] || ((value < 1 || value > 65535)); then
    die "${name} must be a number from 1 to 65535 (got '${value}')."
  fi
}

port_busy() {
  local port=$1
  node -e '
    const net = require("net");
    const port = Number(process.argv[1]);
    const socket = net.connect({ host: "127.0.0.1", port, timeout: 400 });
    const done = (code) => { socket.destroy(); process.exit(code); };
    socket.on("connect", () => done(0));
    socket.on("timeout", () => done(1));
    socket.on("error", () => done(1));
  ' "$port"
}

app_is_cipherchat() {
  local port=$1
  node -e '
    const port = process.argv[1];
    fetch("http://127.0.0.1:" + port + "/").then(async (response) => {
      const body = await response.text();
      process.exit(response.ok && body.includes("CipherChat") ? 0 : 1);
    }).catch(() => process.exit(1));
  ' "$port"
}

stop_server() {
  local pid="${SERVER_PID:-}"
  SERVER_PID=""
  [[ -n "$pid" ]] || return 0
  if kill -0 "$pid" 2>/dev/null; then
    kill -TERM -"$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    local i
    for ((i = 0; i < 40; i++)); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.5
    done
    if kill -0 "$pid" 2>/dev/null; then
      echo "CipherChat: the server did not exit; forcing it to stop." >&2
      kill -KILL -"$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    fi
    wait "$pid" 2>/dev/null || true
  fi
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM HUP
  if [[ -n "${DOWNLOAD_DIR:-}" && -d "$DOWNLOAD_DIR" ]]; then
    rm -rf "$DOWNLOAD_DIR" || true
  fi
  stop_server || true
  exit "$status"
}

open_browser() {
  local url=$1
  if [[ "${CIPHERCHAT_NO_BROWSER:-}" == "1" ]]; then
    return 0
  fi
  case "$(uname -s)" in
    Darwin)
      if command -v open >/dev/null 2>&1; then
        open "$url" >/dev/null 2>&1 || echo "CipherChat: open ${url} in a browser." >&2
        return 0
      fi
      ;;
    *)
      if command -v xdg-open >/dev/null 2>&1; then
        if command -v setsid >/dev/null 2>&1; then
          setsid xdg-open "$url" >/dev/null 2>&1 &
        else
          xdg-open "$url" >/dev/null 2>&1 &
        fi
        return 0
      fi
      if command -v open >/dev/null 2>&1; then
        open "$url" >/dev/null 2>&1 || true
        return 0
      fi
      ;;
  esac
  echo "CipherChat: open ${url} in a browser." >&2
}

wait_until_ready() {
  local port=$1 pid=$2
  local i
  for ((i = 1; i <= 180; i++)); do
    if ! kill -0 "$pid" 2>/dev/null; then
      wait "$pid" 2>/dev/null || true
      die "the server exited before it was ready. The message above is the reason."
    fi
    if app_is_cipherchat "$port"; then
      return 0
    fi
    if ((i == 1 || i % 15 == 0)); then
      echo "CipherChat: waiting for http://127.0.0.1:${port}/ …"
    fi
    sleep 1
  done
  die "the server did not respond on port ${port} within 3 minutes."
}

start_server() {
  # Own process group so Ctrl+C can stop npm, the relay, and embedded Postgres together.
  if command -v setsid >/dev/null 2>&1; then
    setsid npm run start --workspace @relayview/server < /dev/null &
  elif command -v perl >/dev/null 2>&1; then
    perl -e 'setpgrp(0, 0); exec @ARGV or die $!' npm run start --workspace @relayview/server < /dev/null &
  else
    npm run start --workspace @relayview/server < /dev/null &
  fi
  SERVER_PID=$!
}

main() {
  cd "$ROOT"
  trap cleanup EXIT INT TERM HUP
  ensure_os_packages
  ensure_postgres_os_user
  echo "CipherChat: setting up ${ROOT}"
  [[ -f "$ROOT/package-lock.json" ]] || die "package-lock.json is missing, so npm ci cannot run."

  local port="${PORT:-3001}"
  local pgport="${PGPORT:-5499}"
  require_port_number "$port" "PORT"
  require_port_number "$pgport" "PGPORT"

  local node_bin
  node_bin="$(ensure_node)"
  use_node "$node_bin"

  local url="http://127.0.0.1:${port}/"
  if port_busy "$port" && app_is_cipherchat "$port"; then
    echo "CipherChat: already running at ${url}"
    echo "CipherChat: leave the existing window open. Press Ctrl+C there to stop."
    open_browser "$url"
    return 0
  fi
  if port_busy "$port"; then
    die "port ${port} is already in use by another program. Stop it, or run: PORT=3002 ./setup.sh"
  fi
  if port_busy "$pgport"; then
    echo "CipherChat: port ${pgport} is already accepting connections. The relay reuses it when it is a previous CipherChat database. If startup fails, stop that program or run: PGPORT=5500 ./setup.sh" >&2
  fi

  local did_install=0 did_build=0
  if needs_install; then
    echo "CipherChat: installing dependencies…"
    run_npm ci --include=dev
    did_install=1
  fi
  if needs_install; then
    die "dependencies are still incomplete after npm ci."
  fi
  if needs_build; then
    echo "CipherChat: building the app…"
    run_npm run build
    did_build=1
  fi
  if [[ "$did_install" == "0" && "$did_build" == "0" ]]; then
    echo "CipherChat: dependencies and build are up to date."
  fi
  dist_is_build "$ROOT/client/dist/index.html" || die "the production build did not create client/dist/index.html."

  if port_busy "$port"; then
    die "port ${port} is already in use by another program. Stop it, or run: PORT=3002 ./setup.sh"
  fi

  export NODE_ENV=production
  export PORT="$port"
  export PGPORT="$pgport"
  if [[ "$(id -u)" -eq 0 ]]; then
    mkdir -p "$ROOT/server/.pg-data"
    chown "postgres:$(id -gn postgres)" "$ROOT/server/.pg-data"
  fi
  start_server
  wait_until_ready "$port" "$SERVER_PID"
  echo "CipherChat: running at ${url}"
  echo "CipherChat: leave this window open. Press Ctrl+C to stop."
  open_browser "$url"

  while [[ -n "${SERVER_PID}" ]] && kill -0 "$SERVER_PID" 2>/dev/null; do
    wait "$SERVER_PID" || true
  done
  if [[ -n "${SERVER_PID}" ]]; then
    echo "CipherChat: the server exited." >&2
  fi
  SERVER_PID=""
}

if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
