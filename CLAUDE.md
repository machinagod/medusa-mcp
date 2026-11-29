# CLAUDE.md

## Formatting (Prettier, pre-commit hook)

Prettier is pinned to **3.7.4** exactly (`devDependencies`). `.prettierrc`:
4-space indent, double quotes, semicolons, no trailing commas, width 80
(2-space for JSON, YAML and Markdown). `.prettierignore` skips build output,
lockfiles, the vendored Medusa OpenAPI specs (`src/oas/`), the types generated
from them (`src/types/{admin,store}-json.ts`) and `test-server/` (a separate
yarn project). `npm run format` / `npm run format:check`.

- **Hook**: `.githooks/pre-commit` formats the _staged_ files with
  `node_modules/.bin/prettier` and re-stages them. A partially staged file is
  formatted in the index only (unstaged edits never enter the commit).
  Unparseable code fails the commit. Skip once with `git commit --no-verify` or
  `SKIP_PRETTIER_HOOK=1`.
- **Install**: the `prepare` script (`npm install` / `npm ci`) runs
  `.githooks/install.sh`, which sets `git config core.hooksPath .githooks` if
  it is unset. It is a no-op in CI, in the Docker build and outside a git
  checkout, and never overrides another `core.hooksPath` (then set it by hand).
  Worktrees share the setting.
- **CI**: the `format` job in `.github/workflows/ci.yml` runs
  `prettier --check .` with the pinned version on PRs and master, without an
  install and independent of the test and Docker jobs.
- **ESLint** is not a formatter here: `eslint-config-prettier` (last in
  `extends`) switches off its style rules, and there is no
  `eslint-plugin-prettier`, so formatting is enforced once, by Prettier.
- **Blame**: whole-repo reformat commits are listed in `.git-blame-ignore-revs`
  (GitHub uses it automatically; locally run
  `git config blame.ignoreRevsFile .git-blame-ignore-revs` once).
- **Bumping Prettier**: change the exact version in `package.json` and the
  lockfile (npm 10, as bundled with Node 22 in CI), run `npm run format` as its
  own commit, and add that commit's sha to `.git-blame-ignore-revs`. Prettier is
  not always idempotent, so `npm run format` and the hook run a second pass.
