set -euo pipefail
: "${MODELSCOPE_TOKEN:?Set MODELSCOPE_TOKEN in the GitHub repository Actions secrets}"
: "${RUNNER_TEMP:?}" "${GITHUB_SHA:?}" "${STUDIO_API:?}"

curl -fsS --max-time 30 --retry 2 "$STUDIO_API" |
  jq -e '.success and .data.hardware == "platform/2v-cpu-8g-mem" and .data.sdk_type == "docker"' >/dev/null

studio_git() {
  GIT_TERMINAL_PROMPT=0 git -c credential.helper= \
    -c 'credential.helper=!f() { if [ "$1" = get ]; then printf "username=oauth2\npassword=%s\n" "$MODELSCOPE_TOKEN"; fi; }; f' "$@"
}

cd "$RUNNER_TEMP"
studio_git clone --depth 1 --branch master https://www.modelscope.cn/studios/KiteEater/zj-saleAgent.git studio
cd studio
grep -Fq 'ADD runtime.tar.gz /app/' Dockerfile
grep -Fq 'MIND_API_KEY' Dockerfile
sed -i 's|DATABASE_URL=/tmp/sales/cangting\.db$|DATABASE_URL=/mnt/workspace/zj-saleagent/cangting.db|' Dockerfile
grep -Eq '^ENV .*DATABASE_URL=/mnt/workspace/zj-saleagent/cangting\.db$' Dockerfile
cp ../runtime.tar.gz runtime.tar.gz
git add -- Dockerfile runtime.tar.gz
if ! git diff --cached --quiet; then
  git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' commit -m "Deploy $GITHUB_SHA"
  studio_git push origin HEAD:master
fi

curl -fsS --max-time 60 -X POST -H "Authorization: Bearer $MODELSCOPE_TOKEN" "$STUDIO_API/deploy" |
  jq -e 'if .success then .data.status else error("ModelScope rejected deployment") end'
