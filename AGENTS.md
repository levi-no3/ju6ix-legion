# Ju6ix Legion 1.0 Harness

This repository is the **Ju6ix Legion 1.0 harness**, a local-first AI coding
agent published by Ju6ix. It is an independent project, not a DeepSeek product,
and is not affiliated with any model provider.

Some Legion modules adapt MIT-licensed upstream code. That is third-party
attribution only, documented in `THIRD_PARTY_NOTICES.md`; it does not define
this project's name, publisher, or identity. Do not describe this application,
its UI, or its releases as a DeepSeek product.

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
