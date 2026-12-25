# CI / CD

CI/CD runs on **GitHub Actions**. The workflows live in `.github/workflows/`,
with `ci.yml` as the entry point that fans out to per-surface build and deploy
jobs.

> **History:** the pipeline ran on CircleCI while the repo was private.
> Envpilot is open source now, so GitHub Actions minutes are free and CI moved
> back to it. `.circleci/` has been deleted.

## Triggers

`ci.yml` runs on:

- **`push` to `main`** — quality gate, per-surface builds, and deploys.
- **`pull_request`** — quality gate and builds only (no deploys).
- **`workflow_dispatch`** — manual runs.

## Quality gate first

Every run has a consolidated **checks** job: prettier, lint, typecheck, build,
and test via Turborepo, plus a Convex `tsc` pass and a **gitleaks** secret scan
(`.gitleaks.toml` allowlists known example strings). Turborepo runs only for the
packages the change touched and their dependents (PRs diff against their base,
main pushes against the previous main head, manual runs check everything). A
change under `convex/` also checks web, admin and cli, which import it.

The JetBrains build and the Docker smoke test run beside **checks**, not after
it. A single required status check, **All checks passed**, waits for all of
them and gates everything downstream: red means nothing ships.

## Change detection

A `changes` job maps changed paths to **surfaces**, so only the relevant build
jobs do real work. Its filters are positive patterns only: paths-filter ORs
every pattern, so a `!x/**` entry would match every file outside `x`.

| Changed path                                       | Surface(s)                                      |
| -------------------------------------------------- | ----------------------------------------------- |
| `convex/`                                          | convex; also checks web, admin, cli             |
| `apps/web`, `apps/blog`, `apps/docs`, `apps/admin` | web / blog / docs / admin                       |
| `apps/cli`, `apps/vscode-extension`                | cli / extension                                 |
| `apps/jetbrains-plugin`                            | jetbrains                                       |
| `packages/github-action`                           | action                                          |
| `packages/ui`                                      | all JS surfaces; deploys web, admin, blog, docs |
| root manifests / shared config                     | all JS surfaces                                 |
| `ci.yml`, `.github/actions/`                       | all surfaces                                    |

## Deploys (main only)

Deploy jobs run only on `push` to `main`, **backend first** — client publishes
and Vercel deploys that depend on the backend contract require `deploy-convex`:

```
deploy-convex
  ├─ seeds when their source data changed, or all on a deploy-convex.yml dispatch:
  │    seed-feature-registry, seed-tier-features,
  │    seed-role-registry
  → publish-cli (npm) + publish-extension (Open VSX) + publish-action (public repo)
  → deploy-jetbrains (signed plugin → JetBrains Marketplace, version-guarded)
  → deploy-homebrew
  → deploy-web / deploy-blog / deploy-docs / deploy-admin  (vercel deploy --prod)
  → release (GitHub release with .tgz / .vsix artifacts)
```

Vercel's own git integration is disabled in each app's `vercel.json` — prod
deploys happen only through the `deploy-*` jobs.

`deploy-cli`, `deploy-extension` and `deploy-jetbrains` each compare the local
version against the registry (npm, Open VSX, JetBrains Marketplace) and skip
the publish when it is not ahead — a registry lookup failure fails the job
loudly rather than blind-publishing. Bumping the version is the release
trigger; a push that only touches docs inside those app folders is a no-op.

### Auto-seeding

After a deploy, each seed runs only when its own source data changed in that
push, so a release that adds a gated feature or a role is live the moment it
deploys, with no admin-panel step:

| Seed                    | Runs when this changed                                         |
| ----------------------- | -------------------------------------------------------------- |
| `seed-feature-registry` | `convex/lib/seedData.ts`                                       |
| `seed-tier-features`    | `convex/features/admin/migrations.ts`                          |
| `seed-role-registry`    | `convex/lib/seedData.ts`, `roleProfiles.ts`, `capabilities.ts` |

Dispatching `deploy-convex.yml` from `main` runs all three. All handlers are
idempotent upserts. Tier definitions (`seed-tier-definitions`) are never seeded
by CI; see [`SELF_HOSTING.md`](./SELF_HOSTING.md).

## Required repository secrets

Deploys read these from **Settings → Secrets and variables → Actions**:

```
CONVEX_DEPLOY_KEY   NEXT_PUBLIC_CONVEX_URL   WORKOS_CLIENT_ID
NPM_TOKEN   OPEN_VSX_TOKEN   VSCODE_MARKETPLACE_TOKEN (optional)
ACTION_PUBLISH_TOKEN   HOMEBREW_TAP_PAT
VERCEL_TOKEN   VERCEL_ORG_ID
VERCEL_PROJECT_ID_WEB   VERCEL_PROJECT_ID_ADMIN
VERCEL_PROJECT_ID_BLOG  VERCEL_PROJECT_ID_DOCS
```

`ADMIN_SECRET` is read from the Convex deployment's own env (via the deploy
key), so it isn't a GitHub secret. `GITHUB_TOKEN` is automatic.

## Role and flow tests

The `test-stack` job boots a local Convex, a fake WorkOS and a production web
build, then checks what every role can do and drives the main flows. It needs
no secrets, so fork PRs run it, and `checks-passed` needs it, so a failure
blocks the merge and every deploy. Download `test-results-page` from the run
and open `index.html` for the grid and the videos. Run the same thing locally
with `bun run test:app`.
