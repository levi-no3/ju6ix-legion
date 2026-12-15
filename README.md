# Ju6ix Legion 1.0

A local-first AI agent for your terminal and desktop. Legion streams from your
chosen model provider, works inside your repository with real file and shell
tools, and keeps sessions, settings, and credentials on your machine.

The runtime is dependency-free TypeScript on Node.js built-ins: no third-party
npm packages are loaded when the application runs.

## Highlights

- **Multiple providers** - OpenAI-compatible endpoints (OpenAI, OpenRouter,
  Sandbase, and custom base URLs), Anthropic, and local Ollama models. OpenRouter
  ships with a free-model roster, including vision and tool-calling models.
- **Terminal and web** - an interactive CLI plus a local web UI served on
  `127.0.0.1` with a per-run access token.
- **Desktop app** - a small WebView2 shell for Windows with a per-user installer.
- **Agent tools** - read, write, edit, list, glob, grep, shell, web fetch, todo
  plans, and subagents.
- **Sessions that persist** - resume by id or continue the latest session for a
  directory, switch models per session, attach images with vision-capable
  models, and browse history.
- **Approval-aware safety** - ask or yolo modes, scoped "always allow" grants,
  and typed confirmation for destructive shell commands.
- **Extensible core** - the Legion modules provide a plugin kernel, MCP client,
  skills, jobs and schedules, reminders, worktrees, webhooks, teams, LSP and ACP
  bridges, an API gateway, bundles, and account sign-in.

## Requirements

| Component | Requirement |
| --- | --- |
| Build and CLI | Node.js 20.3 or newer (CI uses Node 24) |
| Desktop shell | Windows 10/11 with the WebView2 runtime (included with current Windows) |
| Desktop build | .NET Framework 4.x (`csc.exe`), included with Windows |
| Shell tool | PowerShell on Windows, `bash` elsewhere |
| Worktree tools | Git |

## Quick start

```sh
git clone <repository-url>
cd agent-harness   # or the repository folder name
npm ci
npm run build
npm start
```

`npm start` runs `node dist/src/cli.js`. On Windows you can also use
`harness.cmd` after building. To run one prompt and exit:

```sh
node dist/src/cli.js -p "Summarize this repository"
```

If Ollama is running locally, the first launch can configure it automatically.
Otherwise set a provider and key in the config file or through the environment.

## Web interface

```sh
node dist/src/cli.js web --no-open
# open http://127.0.0.1:4317/
```

The server binds to loopback only. Use `--port` to change the port. The web UI
includes the chat, session list, model picker, workspace switcher, approval
cards, subagent list, and settings.

## Desktop app (Windows)

From a checkout with Node.js and .NET Framework installed:

```bat
desktop\install.cmd
```

The installer builds the project and desktop shell, installs to
`%LOCALAPPDATA%\Programs\Ju6ix Legion 1.0`, bundles `node.exe`, creates a Start
Menu shortcut, and registers an uninstaller. Options:

```powershell
# Use the existing build output and do not launch the app afterwards
.\desktop\install.ps1 -SkipBuild -NoLaunch

# Install somewhere else
.\desktop\install.ps1 -TargetDir "$env:TEMP\Ju6ixLegion"
```

The desktop shell can also be built alone with `desktop\build.cmd`. Tagged
releases can attach a portable zip built by `desktop\package.ps1`, which
includes a bundled Node runtime and needs no installation.

## Configuration

User state lives in `~/.ju6ix-legion` (`%USERPROFILE%\.ju6ix-legion` on Windows):

- `config.json` - provider profiles, models, approval policy, and limits
- `credentials.json` - credential store entries
- `sessions/` - session history
- `settings/`, `storage/`, `skills/`, `attachments/`, `spill/` - local services

Set `JU6IX_HOME` (or `HARNESS_HOME`) to relocate all of it. Provider settings
can also come from the environment:

| Variable | Purpose |
| --- | --- |
| `HARNESS_PROVIDER` | `ollama`, `openai`, `openrouter`, `sandbase`, or `anthropic` |
| `HARNESS_MODEL` | Override the model |
| `HARNESS_BASE_URL` | Override the provider base URL |
| `HARNESS_API_KEY` | Shared API key fallback |
| `OPENAI_API_KEY` | OpenAI (and OpenAI-compatible) key |
| `OPENROUTER_API_KEY` | OpenRouter key (free models available) |
| `ANTHROPIC_API_KEY` | Anthropic key |
| `OLLAMA_HOST` | Ollama endpoint |

API keys can end up in `config.json` when entered through the UI. Protect that
directory and never commit it; `.gitignore` already excludes `.ju6ix-legion/`,
`.env`, and credential files.

## Safety and approvals

Legion executes commands on your machine. Treat model output as untrusted.

- **Ask mode** (default) prompts before writes and shell calls.
- **Yolo mode** skips prompts for non-destructive calls, but destructive shell
  commands still require a typed `yes` unless destructive approval is enabled
  explicitly.
- **Web UI** enforces the same destructive confirmation: type `yes` to unlock
  the allow buttons.
- Shell environments are scrubbed of credential-shaped variables, and file
  tools stay inside the workspace unless extra roots are allowed. Add extra
  roots under **Settings → Allowed folders** in the web UI; changes apply to new
  tool calls immediately. **Settings → Entire PC** lifts the workspace boundary
  for every drive; use it only when you intend to give Legion unrestricted
  access to the machine. Credential paths still require explicit approval.

Do not paste secrets into prompts, and only grant approvals you would perform
yourself. See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Development

```sh
npm run typecheck   # TypeScript, no emit
npm test            # build, then run all node:test suites (183 tests)
npm run build       # compile to dist/
```

Tests run against `dist/`, so `npm test` always rebuilds first. The suite covers
the kernel, providers, sessions, tools, approvals, web server, and each Legion
phase, including a real fake-stdio LSP server.

```
src/                 CLI, providers, tools, web server, UI
src/legion/          dependency-free harness core and services
web/                 static web interface
desktop/             WebView2 shell and per-user installer
tests/               node:test suites
dist/                generated build output (not committed)
```

Keep runtime dependencies at zero: use `node:` built-ins and add dev-only
tooling if you must. Pull requests are welcome; please run typecheck and the
full suite first.

## Notes

- The desktop shell targets Windows. The CLI and web UI are portable, but the
  default shell integration is PowerShell on Windows and `bash` elsewhere.
- Anthropic brand fonts are not redistributed with this project. A local
  checkout without them falls back to the system font stack. See
  [web/fonts/README.md](web/fonts/README.md).
- No model or API key is bundled; you supply both.
- Ju6ix Legion 1.0 is an independent project. DeepSeek Harness is a separate
  upstream project whose MIT-licensed code and architecture informed parts of
  the Legion core; it is not this application's name or publisher.

## License

MIT - see [LICENSE](LICENSE). Portions are derived from the MIT-licensed
DeepSeek Harness project and other third-party components; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
