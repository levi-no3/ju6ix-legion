# Ju6ix Legion 1.0 Harness

This repository is the **Ju6ix Legion 1.0 harness**, a local-first AI coding
agent published by Ju6ix. It is not DeepSeek Harness and is not published by
DeepSeek.

Some Legion modules are ported from or inspired by the MIT-licensed DeepSeek
Harness packages (`@deepseek-ai/dsh-*`). Those references are upstream
attribution only. Do not describe this application, its UI, or its releases as
"DeepSeek Harness."

## Project layout

```
src/                 CLI, providers, tools, web server, UI
src/legion/          dependency-free harness core and services
web/                 static web interface
desktop/             WebView2 shell and per-user installer
tests/               node:test suites
```

## Checks

```sh
npm run typecheck
npm test
```

Runtime dependencies stay at zero; use Node.js built-ins.
