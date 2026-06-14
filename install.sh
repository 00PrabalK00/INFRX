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
  *":$INSTALL_DIR:"*)
    PATH_NEEDS_BIND=0
    ;;
  *)
    PATH_NEEDS_BIND=1
    ;;
esac

if [ "$PATH_NEEDS_BIND" = "1" ]; then
  SHELL_RC=""
  EXPORT_LINE="export PATH=\"$INSTALL_DIR:\$PATH\""
  case "${SHELL:-}" in
    */zsh)  SHELL_RC="$HOME/.zshrc" ;;
    */bash) SHELL_RC="$HOME/.bashrc" ;;
    */fish) SHELL_RC="$HOME/.config/fish/config.fish"
            EXPORT_LINE="set -gx PATH $INSTALL_DIR \$PATH" ;;
  esac

  if [ -n "$SHELL_RC" ]; then
    mkdir -p "$(dirname "$SHELL_RC")"
    touch "$SHELL_RC"
    if ! grep -Fq "$INSTALL_DIR" "$SHELL_RC" 2>/dev/null; then
      {
        echo ""
        echo "# Added by InfrenceX installer"
        echo "$EXPORT_LINE"
      } >> "$SHELL_RC"
      echo "Added $INSTALL_DIR to PATH in $SHELL_RC"
      echo "Open a new shell, or run: source $SHELL_RC"
    else
      echo "$SHELL_RC already references $INSTALL_DIR; nothing to add."
    fi
  else
    echo "Could not detect shell rc; add this line to your shell config:"
    echo "  $EXPORT_LINE"
  fi
fi

echo ""
echo "Next steps:"
echo "  infrencex login --with-api-key"
echo "  infrencex             # start interactive session, then type /help"
