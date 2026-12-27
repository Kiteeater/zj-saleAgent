set -euo pipefail
: "${RUNNER_TEMP:?}" "${GITHUB_SHA:?}"
test -s apps/web/dist/index.html
test -s apps/server/dist/index.js
test -s packages/shared/dist/index.js
printf '{"revision":"%s","build":"%s-%s"}\n' "$GITHUB_SHA" "${GITHUB_RUN_ID:?}" "${GITHUB_RUN_ATTEMPT:?}" > apps/web/dist/deployment.json
export COPYFILE_DISABLE=1
tar -czf "$RUNNER_TEMP/runtime.tar.gz" \
  --exclude='*.map' --exclude='*.ts' --exclude='eval' --exclude='*.db*' --exclude='.env*' \
  package.json pnpm-lock.yaml pnpm-workspace.yaml \
  packages/shared/package.json packages/shared/dist \
  apps/server/package.json apps/server/dist apps/web/package.json apps/web/dist
