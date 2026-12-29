#!/bin/bash
# Installed outside the checkout in a disposable guest. A public repository's runner labels are public.
set -eu
repo=openartifactsai/open-artifacts
test "$GITHUB_REPOSITORY" = "$repo"
test "$GITHUB_WORKFLOW_REF" = "$repo/.github/workflows/desktop-release.yml@$GITHUB_REF"
test "$GITHUB_JOB" = build
test "$GITHUB_RUN_ATTEMPT" = 1
test "$GITHUB_SHA" = "$GITHUB_WORKFLOW_SHA"
test "$GITHUB_SHA" = "$(/bin/cat /Users/signer/.release-sha)"
case "$GITHUB_EVENT_NAME:$GITHUB_REF" in
  workflow_dispatch:refs/heads/main) ;;
  push:refs/tags/*|workflow_dispatch:refs/tags/*)
    [[ "$GITHUB_REF" =~ ^refs/tags/desktop-v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || exit 1 ;;
  *) exit 1 ;;
esac
echo 'Accepted the pinned Desktop signing job.'
