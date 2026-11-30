#!/usr/bin/env bash
# Commit a research run to the results branch: research/runs/<date>.txt and
# .json, and research/README.md, the leaderboard from the latest run. Run from
# paper-desk/ with the folder `npm run research -- --out DIR` wrote.
#
#   RESULTS_BRANCH  branch to commit to (default paper-desk-results)
#   RESULTS_REMOTE  git remote to push to (default origin)
set -euo pipefail

out="${1:?usage: save-research.sh DIR}"
branch="${RESULTS_BRANCH:-paper-desk-results}"
remote="${RESULTS_REMOTE:-origin}"
cli=(node --disable-warning=ExperimentalWarning src/cli.js)
[ -f "$out/result.json" ] || { echo "no research result in $out, nothing to save"; exit 0; }

work="$(mktemp -d)"
tree="$work/results"
if git ls-remote --exit-code --heads "$remote" "$branch" > /dev/null; then
  git fetch --quiet "$remote" "$branch"
  git worktree add --quiet -B "$branch" "$tree" FETCH_HEAD
else
  git worktree add --quiet --detach "$tree"
  git -C "$tree" switch --quiet --orphan "$branch"
fi

name="$(node -p "require(process.argv[1]).ranAt.slice(0, 16).replace(':', '')" "$out/result.json")"
mkdir -p "$tree/research/runs"
cp "$out/report.txt" "$tree/research/runs/$name.txt"
cp "$out/result.json" "$tree/research/runs/$name.json"
"${cli[@]}" research-page "$out/result.json" > "$tree/research/README.md"
# The front page links to the leaderboard; rebuild it in case this is the first run.
"${cli[@]}" results-index "$tree" > "$tree/README.md"

git -C "$tree" add -A
git -C "$tree" -c user.name="github-actions[bot]" \
  -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "Research run $name"
git -C "$tree" push --quiet "$remote" "$branch"
git worktree remove --force "$tree"
echo "saved research/runs/$name to $branch"
