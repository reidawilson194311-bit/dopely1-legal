#!/usr/bin/env bash
# Commit the last night's report to the results branch, so every night can be
# read on GitHub without downloading anything. Run from paper-desk/ after a night.
#
#   RESULTS_BRANCH  branch to commit to (default paper-desk-results)
#   RUN_LABEL       added to the file name so two runs on one day never collide
#   RESULTS_REMOTE  git remote to push to (default origin)
set -euo pipefail

branch="${RESULTS_BRANCH:-paper-desk-results}"
label="${RUN_LABEL:-local}"
remote="${RESULTS_REMOTE:-origin}"
cli=(node --disable-warning=ExperimentalWarning src/cli.js)
work="$(mktemp -d)"
json="$work/night.json"

if ! "${cli[@]}" night-json > "$json"; then
  echo "no night in the db, nothing to save"
  exit 0
fi
name="$(node -p "require(process.argv[1]).date" "$json")-$label"

tree="$work/results"
if git ls-remote --exit-code --heads "$remote" "$branch" > /dev/null; then
  git fetch --quiet "$remote" "$branch"
  git worktree add --quiet -B "$branch" "$tree" FETCH_HEAD
else
  git worktree add --quiet --detach "$tree"
  git -C "$tree" switch --quiet --orphan "$branch"
fi

mkdir -p "$tree/nights"
cp "$json" "$tree/nights/$name.json"
{ "${cli[@]}" report; echo; "${cli[@]}" tune; } > "$tree/nights/$name.txt"
"${cli[@]}" results "$tree/nights" > "$tree/README.md"

git -C "$tree" add -A
git -C "$tree" -c user.name="github-actions[bot]" \
  -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "Night $name"
git -C "$tree" push --quiet "$remote" "$branch"
git worktree remove --force "$tree"
echo "saved nights/$name to $branch"
