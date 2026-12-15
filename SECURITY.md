# Security Policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private
vulnerability reporting ("Report a vulnerability" under the Security tab) or
contact the maintainer listed on the repository profile.

Include a description, reproduction steps, and the affected version. We will
acknowledge the report and work on a fix before public disclosure.

## Scope and threat model

Ju6ix Legion is a local AI agent. It can read and write files and execute shell
commands on your machine, so model output must be treated as untrusted input.

Built-in mitigations:

- The web server listens on `127.0.0.1` only and requires a per-run token.
- Tool calls can require explicit approval. Destructive commands require typed
  confirmation (`yes`), in the terminal and in the web interface.
- Subprocess environments are scrubbed of credential-shaped variables.
- File tools confine paths to the session workspace unless additional roots
  are explicitly allowed. Enabling **Settings → Entire PC** lifts that boundary
  for all drives; credential paths still require approval.
- The runtime has zero third-party npm dependencies.

No mitigation replaces your judgment: review approvals, avoid `yolo` mode with
untrusted content, and never paste secrets into prompts.
