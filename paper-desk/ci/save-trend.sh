#!/usr/bin/env bash
# Commit one trend-desk rebalance to the results branch: trend/rebalances/<date>.json,
# trend/README.md (performance since the start) and the front page. Run from
# paper-desk/ with the folder `trend-rebalance --out DIR` wrote. Dry runs and
# skipped weeks are not saved. A second run on the same day (a forced re-run)
# is saved as <date>-2.json, <date>-3.json, ..., so the first record stays.
#
#   RESULTS_BRANCH  branch to commit to (default paper-desk-results)
#   RESULTS_REMOTE  git remote to push to (default origin)
set -euo pipefail

out="${1:?usage: save-trend.sh DIR}"
branch="${RESULTS_BRANCH:-paper-desk-results}"
remote="${RESULTS_REMOTE:-origin}"
cli=(node --disable-warning=ExperimentalWarning src/cli.js)
file="$out/rebalance.json"
[ -f "$file" ] || { echo "no rebalance in $out, nothing to save"; exit 0; }
if [ "$(node -p "const r = require(process.argv[1]); r.dryRun || r.skipReason ? 'no' : 'yes'" "$file")" != "yes" ]; then
  echo "dry run or skipped week: not saved"
  exit 0
fi

work="$(mktemp -d)"
tree="$work/results"
if git ls-remote --exit-code --heads "$remote" "$branch" > /dev/null; then
  git fetch --quiet "$remote" "$branch"
  git worktree add --quiet -B "$branch" "$tree" FETCH_HEAD
else
  git worktree add --quiet --detach "$tree"
  git -C "$tree" switch --quiet --orphan "$branch"
fi

day="$(node -p "require(process.argv[1]).at.slice(0, 10)" "$file")"
mkdir -p "$tree/trend/rebalances"
name="$day"
n=2
while [ -e "$tree/trend/rebalances/$name.json" ]; do
  name="$day-$n"
  n=$((n + 1))
done
[ "$name" = "$day" ] || echo "already a rebalance saved for $day: this run is saved as $name.json, the first is kept"
cp "$file" "$tree/trend/rebalances/$name.json"
"${cli[@]}" trend-page "$tree/trend/rebalances" > "$tree/trend/README.md"
"${cli[@]}" results-index "$tree" > "$tree/README.md"

git -C "$tree" add -A
git -C "$tree" -c user.name="github-actions[bot]" \
  -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "Evidence desk rebalance $name"
git -C "$tree" push --quiet "$remote" "$branch"
git worktree remove --force "$tree"
echo "saved trend/rebalances/$name to $branch"
