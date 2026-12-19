# Life.ai

Single-owner life chronicle (Vite/React SPA + Cloudflare Worker + D1 `life`, `ts-worker-web`) combining imported health, GPS, finance, and write-only Connect snapshots.
Docs: [README](README.md) · [Docs](docs/README.md) · [Architecture](docs/08-chronicle-rewrite.md) · [Domain Contracts](docs/30-domain-contracts.md) · [Dev & Deploy](docs/07-development.md) · [Quality](docs/11-quality.md) · [Retrospective](Retrospective.md)

## Commands & Pitfalls

- Runtime: Bun 1.5.0 + Node 26.x LTS (`.node-version`; required for `cf` CLI), strict TS (`bun check --no-script`), native `bun fmt` + `bun lint` + `bun test` (no Next.js/Google OAuth/local SQLite prod); secrets live in ignored `.env*`/`.dev.vars*`.
- Local dev: `bun run db:migrate` (local D1 UUID `00000000-0000-4000-8000-000000000001` in `.cloudflare/state`, `--dir worker/migrations`) then `bun run dev` (`cf dev --mode local`, `https://life.dev.hexly.ai` -> `127.0.0.1:7011`; `37011` unused).
- `cf` CLI commands: `cf workers types` (`cf-typegen` -> `.cloudflare/types/index.d.ts`), `cf build` (Build Output v1 -> `.cloudflare/output`), `cf deploy --prebuilt --dry-run` (`deploy:check`).
- Test scripts: `bun run test:l1` (hook probe), `bun run test:l2` (L3 Worker HTTP), `bun run test:l3` (L4 Playwright; Chromium), `bun run gate:security`.
- Tests need no real credentials (ephemeral keys + loopback fixtures); reject remote bindings/Workers AI and require `_test_marker(env=test)` before cleanup.
- Operational scripts (`data:import`, `diary:eval`, `dev:prod`, `deploy`) need target verification and authorization; never run during doc edits.

## Invariants

- Single owner/dataset: Access gates entry (never partitions by subject/email); verify JWT sig/iss/aud/exp; `life.worker.hexly.ai` serves ingest + `/api/live`.
- Connect tokens are write-only, revocable, hashed at rest, shown once; each replaces only its own UTC hour (incl. future). Keep app/ingest hosts separate.
- Store/compare UTC instants at original precision; Pixiu date-only rows are UTC+8 accounting days (see Domain Contracts).
- Parse complete imports first; included days replace their source scope, absent dates survive, identical replays keep timestamps. `/api/imports` returns 410.
- Never invent times, merge currencies, discard duplicates/raw observations, or commit private exports, coordinates, tokens, or backups.
- CLI and Web share codecs/clients; `--target` must match `/api/data/target`. `bun run dev:prod` always targets prod D1 even via localhost/Caddy.
- MVVM (`src/{models,services,viewmodels}/`, Views render/dispatch; `worker/`, `tests/`) on `@nocoo/basalt`; sync `package.json`, sidebar, `/api/live` versions.
- Preserve 24h timeline, lazy record tabs, sleep/GPS/day semantics, named-circle/settings rules, and stable sidebar identity (see Domain Contracts).
- Keep last successful diaries on failure, stale input, or unavailable sources; validate structured output against sources first; caches never mutate imports.
- AI keys are encrypted; `AI_SETTINGS_KEY` cannot rotate without re-encryption—preserve `AI_SETTINGS_KEY` and existing `.dev.vars.devprod`.
- CD ([pipeline.yml](.github/workflows/pipeline.yml)) migrates D1 `50a1d276-d24b-4c07-82af-e14683116489` (`--dir worker/migrations`) and deploys `cf-output` (`.cloudflare/output`) via `cf@1.0.0` on `main`; manual authorized deploys run `bun run deploy`.

## Quality Exceptions

Follows `system1-quality` ([quality-slots.yml](.github/workflows/quality-slots.yml), `quality / Z1: Gate` required on `main`).

- `L2 Runtime`: `N/A` (covered by `L3`/`L4`); full L3 endpoint/method proof and pre-push ref scoping (`<3min`) are `planned`; doc evidence is `manual`.
- `L1 Unit`: aggregate LCOV `>=90%` lines / `>=90%` functions on `src/{models,services,viewmodels}/` + `worker/` (Views, `**/index.ts`, `**/*.d.ts`, `**/types.ts` excluded), `bun:test/no-focused-tests` + `bun:test/no-disabled-tests` enforced via `S2` `bun lint` (Bun `test.only` exits `0`), 4 strict tsconfigs via `bun check --no-script` (Node 26 required before `cf-typegen`).
- `bun` gaps: `bun lint` omits Biome `css/*`, `html/*`, `performance/noDelete`, and `security/noSecrets` (covered by `G1` `gitleaks`); `bun fmt` ignores `**/*.md`, `**/*.toml`, `**/*.yml`, `**/*.yaml`, `bun.lock`, `.github/workflows/**`, `assets/**`, `public/**`; `bun test --coverage` emits no `BRF`/`BRH` branch records, ignores `/* v8 ignore */`, and omits unimported files (enforced via `base-ci` `bun-test` `lcov_gate.ts` / `scripts/verify-lcov.ts`).
- `P1 Package` runs `cf deploy --prebuilt --dry-run` on `B1` (`.cloudflare/output`); hooks (`.githooks/` via `git config core.hooksPath .githooks`) stay check-only and never bypassed.

## Skills

- `life-data-import` ([SKILL.md](skills/life-data-import/SKILL.md)): local Footprint/Health/Pixiu imports and dry-runs; sync with `scripts/import-data.ts`.

## Resources & Isolation

| Lane     | Endpoint / State                                    | Boundary                                                         |
| -------- | --------------------------------------------------- | ---------------------------------------------------------------- |
| Dev      | `life.dev.hexly.ai` -> `:7011`, `.cloudflare/state` | Integrated Vite Worker (`37011` unused); align Caddy             |
| Prod-dev | `dev:prod`, `:7011`, remote D1 `life`               | Prod D1; preserve server, `AI_SETTINGS_KEY`, `.dev.vars.devprod` |
| L3 / L4  | `:17011`/`:27011`, `.cloudflare/tests/*`            | Fresh SQLite/cache/XDG + `_test_marker`; isolated                |
| Prod     | `life.hexly.ai` / `life.worker.hexly.ai`, D1 `life` | Access `nocoo` (`cloudflare.config.ts`); read-only               |
