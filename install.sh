#!/bin/sh
set -eu

BASE_URL="${INFRENCEX_GATEWAY:-https://infrencex.com}"
INSTALL_DIR="${INFRENCEX_INSTALL_DIR:-$HOME/.local/bin}"

mkdir -p "$INSTALL_DIR"
curl -fsSL "$BASE_URL/downloads/infrencex-cli.mjs" -o "$INSTALL_DIR/infrencex"
chmod 755 "$INSTALL_DIR/infrencex"

echo "Installed InfrenceX CLI to $INSTALL_DIR/infrencex"
case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *) echo "Add $INSTALL_DIR to PATH before running infrencex." ;;
esac
