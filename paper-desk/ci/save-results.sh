#!/usr/bin/env bash
# Commit the last session's report for each desk to the results branch, so
# every session can be read on GitHub without downloading anything. Run from
# paper-desk/ after a run.
#
#   DESKS           desks to save, comma-separated (default meme)
#   RESULTS_BRANCH  branch to commit to (default paper-desk-results)
#   RUN_LABEL       added to the file name so two runs on one day never collide
#   RESULTS_REMOTE  git remote to push to (default origin)
#
# Layout of the branch: README.md totals every desk; <desk>/README.md lists
# that desk's sessions; <desk>/nights/ holds each session's JSON and report.
set -euo pipefail

desks="${DESKS:-meme}"
branch="${RESULTS_BRANCH:-paper-desk-results}"
label="${RUN_LABEL:-local}"
remote="${RESULTS_REMOTE:-origin}"
cli=(node --disable-warning=ExperimentalWarning src/cli.js)
work="$(mktemp -d)"

tree="$work/results"
if git ls-remote --exit-code --heads "$remote" "$branch" > /dev/null; then
  git fetch --quiet "$remote" "$branch"
  git worktree add --quiet -B "$branch" "$tree" FETCH_HEAD
else
  git worktree add --quiet --detach "$tree"
  git -C "$tree" switch --quiet --orphan "$branch"
fi

# Sessions saved before there were several desks were all memecoin nights.
if [ -d "$tree/nights" ] && [ ! -d "$tree/meme" ]; then
  mkdir -p "$tree/meme"
  git -C "$tree" mv nights meme/nights
fi

saved=()
IFS=',' read -ra list <<< "$desks"
for desk in "${list[@]}"; do
  json="$work/$desk.json"
  if ! "${cli[@]}" night-json --desk "$desk" > "$json"; then
    echo "$desk: no session in the db, nothing to save"
    continue
  fi
  name="$(node -p "require(process.argv[1]).date" "$json")-$label"
  mkdir -p "$tree/$desk/nights"
  cp "$json" "$tree/$desk/nights/$name.json"
  { "${cli[@]}" report --desk "$desk"; echo; "${cli[@]}" tune --desk "$desk"; } > "$tree/$desk/nights/$name.txt"
  "${cli[@]}" results "$tree/$desk/nights" --desk "$desk" > "$tree/$desk/README.md"
  saved+=("$desk/nights/$name")
done

if [ ${#saved[@]} -eq 0 ]; then
  git worktree remove --force "$tree"
  exit 0
fi

# Rebuild every desk page (the move above may have orphaned the old one) and the front page.
for d in meme crypto stocks; do
  if [ -d "$tree/$d/nights" ]; then "${cli[@]}" results "$tree/$d/nights" --desk "$d" > "$tree/$d/README.md"; fi
done
"${cli[@]}" results-index "$tree" > "$tree/README.md"

git -C "$tree" add -A
git -C "$tree" -c user.name="github-actions[bot]" \
  -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit --quiet -m "Save ${saved[*]}"
git -C "$tree" push --quiet "$remote" "$branch"
git worktree remove --force "$tree"
echo "saved ${saved[*]} to $branch"
