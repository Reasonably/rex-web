# Notes for coding agents

- To install rex-web for a user, follow `docs/install-ai.md`.
- To change the code: the page is in `web/` (no build step; the gateway serves
  the files as they are), the gateway in `gateway/`, the screen helper in
  `screen/`, artifacts in `gateway/src/artifacts` (server) and `artifacts/`
  (web app, toolbar, tests), agent skills and the `artifact` CLI in `skills/`, and the install and service
  commands in `bin/rexweb`.
- Run `cargo test` in `gateway/` after gateway changes, and `bun test test`
  in `artifacts/` after artifact changes.
- Never enable Tailscale Funnel, and never widen `REXWEB_ALLOW_LOGINS` on your own.
