#!/usr/bin/env bash
# Compatibility shim for legacy `docs/install.sh` one-liners.
set -euo pipefail
exec bash -c "$(curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh)" -- "$@"
