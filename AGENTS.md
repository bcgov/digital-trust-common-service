# AGENTS.md

Instructions for AI coding agents working in this repository.

The full guidance lives in [.github/copilot-instructions.md](.github/copilot-instructions.md), with
path-scoped rules in [.github/instructions/](.github/instructions/) covering NestJS modules, the
database layer, testing, auth and crypto, and the Helm chart. Read those before making changes.

The rules that must never be broken:

- **Tenant isolation is application-enforced.** There is no Postgres row-level security, so never
  remove or weaken a `tenantId` filter.
- **Migrations are immutable.** Never edit one already registered in
  `libs/database/src/data-source.ts`; create a new one with `npm run migration:create`.
- **Never weaken crypto or leak secrets.** No changes to argon2 hashing, the AES-256-GCM envelope,
  required PKCE, or JWKS validation; no keys, tokens, or passwords committed or logged.
- **Config changes span deployment surfaces.** A new env var or mounted path must reach
  `.env.example`, `docker-compose.yml`, the Helm values, and both the app and worker deployment
  templates in the same change.
- **Done means green.** `npm run lint:ci`, `npm run build`, and `npm test` must all pass, with specs
  added for new behaviour. Never use `--no-verify`.
- **No tracker references in repository content.** No issue numbers, issue names, or work-item codes
  (`#1234`, `AU-04`, `CT-05.6`) in code comments, docs, tests, fixtures, config, or user-facing
  text. They belong only in the PR description and commit footer. Follow the `code-review` skill
  (`.github/skills/code-review/SKILL.md`) when writing or reviewing changes.
- **Prefer small, targeted changes.** Change only what the task requires; no opportunistic
  refactors, reformatting, or new abstractions. If a rewrite is genuinely unavoidable, explain why
  first and keep it in its own commit.
- **Commits are Conventional and self-contained.** `<type>(<scope>): <subject>`, enforced by
  commitlint in a `commit-msg` hook and in CI. One logical change per commit, staged explicitly with
  `git add <paths>`, preferably with `--signoff`. Never rewrite history on `main`. Never add a
  `Co-authored-by:` trailer for an AI tool or a "Generated with" footer.
