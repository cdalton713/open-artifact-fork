# Agent app fixtures

The files agent apps keep about their plugins, in the shapes their own command lines wrote them (Claude Code, Codex,
GitHub Copilot CLI and Grok Build, measured on macOS with throwaway homes), and minimal plugin manifests (name and
version). Each folder is a home folder: `test/agent-apps-helpers.ts` copies it into a temporary one, with
`<HOME>` the temporary home folder, `<MARKET>` the managed marketplace folder (`<Open Artifacts home>/agent-plugins`)
and `<OTHER>` another local folder (a checkout's `dist/plugins`).

| Folder | What it is |
| --- | --- |
| `claude/installed` | `open-artifacts` installed from the managed marketplace (0.25.0) |
| `claude/uninstalled` | after `claude plugin uninstall` and `marketplace remove`: empty registries |
| `claude/legacy-leftover` | only the old marketplace `open-artifact` (a checkout), no plugin |
| `claude/disabled` | installed, `enabledPlugins` false |
| `codex/installed` | `open-artifacts` from the managed marketplace, cached as 0.25.0 |
| `codex/legacy` | the old name from a checkout, cached as 0.21.0 |
| `copilot/installed` | `open-artifacts` from the managed marketplace |
| `copilot/uninstalled` | after `copilot plugin uninstall`: the key stays, `false` |
| `copilot/legacy-dangling` | the old name enabled, its marketplace folder now holding the renamed plugin |
| `grok/installed` | `open-artifacts` from `<MARKET>/grok` (0.25.0) |
| `grok/legacy-git` | the old name from a git repository (0.21.0) |
| `grok/uninstalled` | an empty registry; `config.toml` still names the plugin |
| `dsh/link` | a profile depending on `dsh-open-artifacts` by `link:` |
