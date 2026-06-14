#!/bin/sh
set -eu

BASE_URL="${INFRENCEX_GATEWAY:-https://infrencex.com}"
INSTALL_DIR="${INFRENCEX_INSTALL_DIR:-$HOME/.local/bin}"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is required. Install from https://nodejs.org and re-run this script." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
curl -fsSL "$BASE_URL/downloads/infrencex-cli.mjs" -o "$INSTALL_DIR/infrencex"
chmod 755 "$INSTALL_DIR/infrencex"

echo "Installed InfrenceX CLI to $INSTALL_DIR/infrencex"

case ":$PATH:" in
  *":$INSTALL_DIR:"*) ;;
  *)
    echo ""
    echo "Add $INSTALL_DIR to PATH so 'infrencex' is available globally."
    SHELL_RC=""
    case "${SHELL:-}" in
      */zsh) SHELL_RC="$HOME/.zshrc" ;;
      */bash) SHELL_RC="$HOME/.bashrc" ;;
      */fish) SHELL_RC="$HOME/.config/fish/config.fish" ;;
    esac
    if [ -n "$SHELL_RC" ]; then
      echo "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> $SHELL_RC"
    fi
    ;;
esac

echo ""
echo "Next steps:"
echo "  infrencex login --with-api-key"
echo "  infrencex models"
echo "  infrencex doctor"
