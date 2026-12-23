#!/usr/bin/env bash
# One-command installer & updater for llmhive (Linux / macOS / WSL).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh | bash -s -- --start
#
# Re-running this script pulls the latest code, rebuilds, and preserves .env and SQLite data.
set -euo pipefail

REPO_URL="${LLMHIVE_REPO_URL:-https://github.com/Marwan-Ahmed-dev/llmhive.git}"
INSTALL_DIR="${LLMHIVE_DIR:-$HOME/llmhive}"
REF="${LLMHIVE_REF:-main}"
MODE="${LLMHIVE_MODE:-auto}"
PORT="${PORT:-3001}"
HOST_BIND="${HOST_BIND:-127.0.0.1}"
START_AFTER=0

for arg in "$@"; do
  case "$arg" in
    --start)
      START_AFTER=1
      ;;
    --node)
      MODE="node"
      ;;
    --docker)
      MODE="docker"
      ;;
    -h|--help)
      cat <<'EOF'
llmhive installer & updater

Options:
  --start    Start llmhive automatically after installing/updating
  --node     Force native Node.js (20+) installation
  --docker   Force Docker Compose installation
  -h, --help Show this help message

Environment variables:
  LLMHIVE_DIR       Install directory (default: $HOME/llmhive)
  LLMHIVE_REF       Git branch or tag to install (default: main)
  LLMHIVE_MODE      auto | node | docker (default: auto)
  PORT              Server port (default: 3001)
  HOST_BIND         Bind address (default: 127.0.0.1)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

info() { printf '\033[1;34m[llmhive]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[llmhive]\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31m[llmhive]\033[0m %s\n' "$*" >&2; exit 1; }

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "Required command '$1' is not installed."
}

node_major() {
  command -v node >/dev/null 2>&1 || return 1
  node -p "process.versions.node.split('.')[0]" 2>/dev/null || return 1
}

has_docker_compose() {
  command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1
}

generate_hex_key() {
  if command -v node >/dev/null 2>&1; then
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  elif command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  elif [ -r /dev/urandom ]; then
    od -An -tx1 -N32 /dev/urandom | tr -d ' \n'
    echo
  else
    die "Cannot generate ENCRYPTION_KEY: install node or openssl."
  fi
}

ensure_env() {
  local env_file="$INSTALL_DIR/.env"
  if [ -f "$env_file" ] && grep -qE '^ENCRYPTION_KEY=[0-9a-fA-F]{64}' "$env_file"; then
    info "Preserving existing .env and ENCRYPTION_KEY."
    return 0
  fi

  local key
  key="$(generate_hex_key)"
  if [ -f "$env_file" ]; then
    if grep -qE '^ENCRYPTION_KEY=' "$env_file"; then
      info "Existing .env has an empty/invalid ENCRYPTION_KEY — leaving it untouched; please verify $env_file."
      return 0
    fi
    {
      echo ""
      echo "ENCRYPTION_KEY=$key"
    } >> "$env_file"
    info "Appended ENCRYPTION_KEY to existing $env_file."
  else
    cat > "$env_file" <<EOF
ENCRYPTION_KEY=$key
PORT=$PORT
HOST_BIND=$HOST_BIND
NODE_ENV=production
EOF
    chmod 600 "$env_file" 2>/dev/null || true
    info "Created $env_file with a fresh 64-hex AES-256 ENCRYPTION_KEY."
  fi
}

sync_repo() {
  require_cmd git
  if [ -d "$INSTALL_DIR/.git" ]; then
    info "Updating existing checkout in $INSTALL_DIR ($REF)..."
    git -C "$INSTALL_DIR" fetch --tags origin "$REF"
    git -C "$INSTALL_DIR" checkout "$REF"
    git -C "$INSTALL_DIR" pull --ff-only origin "$REF"
  else
    if [ -e "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null || true)" ]; then
      die "Directory $INSTALL_DIR exists and is not empty. Set LLMHIVE_DIR to another path."
    fi
    info "Cloning $REPO_URL ($REF) into $INSTALL_DIR..."
    git clone --branch "$REF" "$REPO_URL" "$INSTALL_DIR"
  fi
}

select_mode() {
  case "$MODE" in
    node|docker)
      echo "$MODE"
      ;;
    auto)
      local maj
      if maj="$(node_major)" && [ "$maj" -ge 20 ]; then
        echo "node"
      elif has_docker_compose; then
        echo "docker"
      else
        die "Need either Node.js 20+ or Docker Compose installed."
      fi
      ;;
    *)
      die "Invalid LLMHIVE_MODE '$MODE' (expected auto, node, or docker)."
      ;;
  esac
}

install_node() {
  local maj
  maj="$(node_major)" || die "Node.js 20+ is required for --node mode."
  [ "$maj" -ge 20 ] || die "Found Node.js v$maj, but Node.js 20+ is required."
  require_cmd npm

  ensure_env
  info "Installing dependencies in $INSTALL_DIR..."
  (
    cd "$INSTALL_DIR"
    if [ -f package-lock.json ]; then
      npm ci || npm install
    else
      npm install
    fi
    info "Building llmhive..."
    npm run build:app
  )

  if [ "$START_AFTER" -eq 1 ]; then
    info "Starting llmhive on http://$HOST_BIND:$PORT ..."
    cd "$INSTALL_DIR"
    exec env PORT="$PORT" HOST="$HOST_BIND" NODE_ENV=production node server/dist/index.js
  else
    info "Done! Start llmhive with:"
    echo "  cd \"$INSTALL_DIR\" && NODE_ENV=production PORT=$PORT node server/dist/index.js"
    echo "Dashboard: http://localhost:$PORT"
  fi
}

install_docker() {
  has_docker_compose || die "Docker with 'docker compose' is required for --docker mode."
  ensure_env
  info "Building and starting Docker Compose service in $INSTALL_DIR..."
  (
    cd "$INSTALL_DIR"
    docker compose up -d --build
  )
  info "Done! llmhive is running on http://localhost:$PORT"
  info "Update anytime by re-running this installer."
}

main() {
  local selected
  selected="$(select_mode)"
  info "Selected mode: $selected"
  sync_repo
  if [ "$selected" = "node" ]; then
    install_node
  else
    install_docker
  fi
}

main
