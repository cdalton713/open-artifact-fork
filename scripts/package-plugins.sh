#!/usr/bin/env bash
# Run after build-plugins.mjs. Each catalog resolves its plugin relative to the extracted folder.
set -euo pipefail
source_dir=${1:-dist/plugins}
output=${2:-dist/plugin-zips}
mkdir -p "$output"
output=$(cd "$output" && pwd)
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

# Doubao Work and Grok Bot are given their archives as they are, without a containing folder.
cp "$source_dir/open-artifacts-doubao.zip" "$source_dir/open-artifacts-grok-bot.zip" "$output/"
for folder in "$source_dir"/*/; do
  app=$(basename "$folder")
  [[ "$app" != doubao && "$app" != grok-bot ]] || continue
  name="open-artifacts-$app"
  mkdir "$stage/$name"
  cp -R "${folder%/}" "$stage/$name/$app"
  case "$app" in
    codex) catalog=.agents ;;
    copilot) catalog=.github ;;
    workbuddy) catalog=.codebuddy-plugin ;;
    claude-code) catalog=.claude-plugin ;;
    cursor|grok) catalog=".$app-plugin" ;;
    *) catalog= ;;
  esac
  if [[ -n "$catalog" ]]; then
    cp -R "$source_dir/$catalog" "$stage/$name/"
  fi
  (cd "$stage" && zip -qr "$name.zip" "$name" -x '*/.DS_Store')
  mv "$stage/$name.zip" "$output/"
done
