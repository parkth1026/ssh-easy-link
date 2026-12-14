# AGENTS.md

`ssh-easy-link` is a cross-platform single-binary Go program. Humans use the local loopback web UI; agents use the `--json` CLI. Both share one engine. Primary code lives under `ssh-easy-link/`.

## Hard constraints

- **Public-repo redaction**: Code, commits, issues, tests, and logs must not contain real IPs, accounts, hostnames, private-domain suffixes, or email addresses. Use RFC 5737 documentation addresses (e.g. `192.0.2.10`) in examples.
- **No password persistence**: Never enter passwords on the user's behalf. Never write passwords into files, argv, or logs. Local `sshd` auth probes must use a non-existent probe account (e.g. `sel_nonexistent_probe_user`).
- **Dependency lock**: Go may use only the standard library and `golang.org/x/sys`. Frontend dependencies are pinned to exact versions. Confirm before adding any new dependency.

## Entry points and on-demand docs

- Discover and run tasks through `./run` (Windows: `.\run.cmd`): fast smoke `test.fast`, compile/guardrails `gate`, pre-commit `gate.precommit`.
- CLI command and report contract: `ssh-easy-link/SKILL.md`
- Engine and system-boundary invariants: `docs/agents/engine-invariants.md`
- Coding standards: `CODING_STANDARDS.md`

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `parkth1026/ssh-easy-link` (via `gh`). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five roles mapped 1:1 (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.
