#!/usr/bin/env bash
# Commit one crypto trend day to the results branch: crypto-trend/days/<date>.json
# (the desk's state for the next run), crypto-trend/README.md and the front
# page. Run from paper-desk/ with the folder `crypto-trend --out DIR` wrote.
# Dry runs and skipped days are not saved.
#
#   RESULTS_BRANCH  branch to commit to (default paper-desk-results)
#   RESULTS_REMOTE  git remote to push to (default origin)
set -euo pipefail

out="${1:?usage: save-crypto-trend.sh DIR}"
branch="${RESULTS_BRANCH:-paper-desk-results}"
remote="${RESULTS_REMOTE:-origin}"
cli=(node --disable-warning=ExperimentalWarning src/cli.js)
file="$out/day.json"
[ -f "$file" ] || { echo "no day in $out, nothing to save"; exit 0; }
if [ "$(node -p "const r = require(process.argv[1]); r.dryRun || r.skipReason ? 'no' : 'yes'" "$file")" != "yes" ]; then
  echo "dry run or skipped day: not saved"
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

name="$(node -p "require(process.argv[1]).asOf" "$file")"
mkdir -p "$tree/crypto-trend/days"
cp "$file" "$tree/crypto-trend/days/$name.json"
"${cli[@]}" crypto-trend-page "$tree/crypto-trend/days" > "$tree/crypto-trend/README.md"
"${cli[@]}" results-index "$tree" > "$tree/README.md"

git -C "$tree" add -A
git -C "$tree" -c user.name="github-actions[bot]" \
  -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "Crypto trend day $name"
git -C "$tree" push --quiet "$remote" "$branch"
git worktree remove --force "$tree"
echo "saved crypto-trend/days/$name to $branch"
