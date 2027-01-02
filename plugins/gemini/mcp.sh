#!/bin/sh
# Open Artifacts' MCP server for the Gemini app (macOS). Gemini's connector runs `/bin/sh <this folder>/mcp.sh`: its
# Command field takes one line, and the server gets no PATH of the person's shell, so this file finds a JavaScript
# runtime itself and runs the launcher beside it (skills/open-artifacts/scripts/open-artifacts.mjs), which runs the
# newest Open Artifacts runtime of this computer as harness `gemini`.
#
# Node.js 22.18 or later, where a terminal would have it (PATH, Homebrew, the nodejs.org installer, Volta, nvm, fnm);
# else Open Artifacts Desktop's own executable, run as Node (ELECTRON_RUN_AS_NODE).
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
launcher="$here/skills/open-artifacts/scripts/open-artifacts.mjs"

# Whether "$1" is Node.js 22.18 or later.
recent() {
  [ -x "$1" ] && "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' 2>/dev/null
}

for node in "$(command -v node 2>/dev/null)" /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" \
  "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/Library/Application\ Support/fnm/node-versions/*/installation/bin/node \
  "$HOME"/.local/share/fnm/node-versions/*/installation/bin/node; do
  if [ -n "$node" ] && recent "$node"; then exec "$node" "$launcher" mcp --harness gemini "$@"; fi
done

for app in "/Applications/Open Artifacts.app" "$HOME/Applications/Open Artifacts.app"; do
  if [ -x "$app/Contents/MacOS/Open Artifacts" ]; then
    ELECTRON_RUN_AS_NODE=1
    export ELECTRON_RUN_AS_NODE
    exec "$app/Contents/MacOS/Open Artifacts" "$launcher" mcp --harness gemini "$@"
  fi
done

echo "Open Artifacts needs Node.js 22.18 or later (https://nodejs.org), or Open Artifacts Desktop, to run on this computer." >&2
exit 127
