# CaseBee Agent Guidelines

## Start Here

- Work from this repository root, not an unrelated Windows workspace.
- Read `README.md` for structure and commands. Use existing docs rather than
  creating a parallel specification or agent-management framework.
- Node >=20 and npm workspaces: `apps/api`, `apps/web`, `packages/shared`.
- Inspect `git status` and relevant code before editing. Preserve unrelated,
  staged and untracked work; do not revert another contributor's changes.
- Keep changes small. Do not change models, install another agent CLI, or
  redesign existing features merely to enable agent development.

## Safety Boundaries

- Do not access application/production data, run historical repairs, sync real
  Gmail/LINE, call live providers, expose services, deploy, or push without
  explicit approval for that operation. Commit only when requested.
- Do not read or print real `.env` files, credentials or tokens. Use synthetic
  fixtures, explicit test variables and mock/local-stub providers.
- `db:migrate`, `db:seed`, smoke, accuracy and reliability scripts may write
  data. Never run them against the default database. Inspect each script's
  guards and setup first; do not weaken a guard to get a passing result.
- For DB tests, create a new disposable database with the script's required
  prefix, explicitly set and verify `DATABASE_URL` and any required test ID,
  disable dotenv loading/live schedulers, and remove only databases created
  by that test run. Do not reuse an application database or inherited secrets.
- Preparation documents are not authorization to perform live acceptance.
- Preserve canonical Customer/Case/Message ownership, human-confirmed fields,
  Review protections and source provenance. Links are not entity merges or
  permission to transfer business verification results.

## Verification

- Safe static checks: `npm run type-check`, `npm run build`, `git diff --check`.
- Existing regression commands are in `apps/api/package.json`; additional
  acceptance scripts are in `apps/api/src/scripts`. There is no single root
  command that safely provisions and runs the entire DB regression suite.
- `node_modules/.bin/tsx apps/api/src/scripts/businessVerificationReliability.ts`
  provisions and cleans its own local isolated databases; inspect its local
  PostgreSQL requirements before running. It uses a local GCIS-shaped stub,
  not live GCIS.
- Read test output, not just exit codes. `extractionAccuracy.ts` currently exits
  zero despite metric mismatches; known baseline evidence is in `docs/26`.
- Report exactly what ran, failures, setup, cleanup and skipped checks.
  Historical results, builds and API tests do not prove browser/live acceptance.

## Existing References

- `docs/02-development-log.md`: update after major changes, per README.
- `docs/04-api-contract.md`, `docs/05-database-schema.md`,
  `docs/08-ai-rag-rules.md`: update affected contracts when behavior changes.
- `docs/23-real-line-acceptance-preparation.md`: live-test approval/safety gates.
- `docs/24-cross-platform-linking-mvp.md`: ownership and scoped linking rules.
- `docs/26-business-verification-reliability.md`: current business verification
  behavior, isolated test evidence and outstanding acceptance limitations.
- Older handoffs/checklists can describe superseded behavior. Verify commands,
  migration ranges and implemented scope against current code before acting;
  in particular, docs/25 predates the business verification implementation.
