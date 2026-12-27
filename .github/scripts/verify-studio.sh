set -euo pipefail
: "${GITHUB_SHA:?}" "${APP_URL:?}" "${STUDIO_URL:?}" "${STUDIO_API:?}"
read_app() {
  curl -fsS --max-time 12 -A 'Mozilla/5.0' -e "$STUDIO_URL" "$APP_URL/$1?revision=$GITHUB_SHA"
}
for attempt in {1..75}; do
  state=$(curl -fsS --max-time 10 "$STUDIO_API" | jq -r '.data.status' || true)
  echo "Check $attempt: $state"
  if [[ "$state" == Running ]] &&
    read_app deployment.json | jq -e --arg sha "$GITHUB_SHA" --arg build "${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}" '.revision == $sha and .build == $build' >/dev/null &&
    read_app api/health | jq -e '.ok and .llmConfigured and .demoSeedEnabled' >/dev/null; then
    echo "Verified $GITHUB_SHA at $STUDIO_URL"
    exit 0
  fi
  sleep 12
done
echo "::error::Revision or health check failed. Check Studio build and runtime logs."
exit 1
