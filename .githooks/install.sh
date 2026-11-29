#!/bin/sh
# Points git at the committed hooks in .githooks/ (the Prettier pre-commit).
# Run by the `prepare` script, i.e. on every `npm install` / `npm ci`. A no-op
# in CI, in Docker builds (no git, no .git) and outside a git checkout; it
# never overrides a core.hooksPath someone set to something else.
[ -n "${CI:-}" ] && exit 0
command -v git >/dev/null 2>&1 || exit 0
root=$(git rev-parse --show-toplevel 2>/dev/null) || exit 0
[ -f "$root/.githooks/pre-commit" ] || exit 0

current=$(git config --get core.hooksPath 2>/dev/null || true)
if [ -z "$current" ]; then
  git config core.hooksPath .githooks &&
    echo "git hooks: core.hooksPath set to .githooks (Prettier pre-commit)"
elif [ "$current" != ".githooks" ]; then
  echo "git hooks: core.hooksPath is '$current'; left unchanged. To use the Prettier pre-commit hook: git config core.hooksPath .githooks" >&2
fi
exit 0
