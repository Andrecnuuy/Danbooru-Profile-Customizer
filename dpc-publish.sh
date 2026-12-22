#!/data/data/com.termux/files/usr/bin/bash
# Puts a release zip (dpc-<version>-repo.zip) into your GitHub repository as one saved version.
#   bash dpc-publish.sh              takes the newest dpc-*repo*.zip from your Downloads folder
#   bash dpc-publish.sh some.zip     takes that file
set -euo pipefail

REPO="${DPC_REPO:-Danbooru-Profile-Customizer-}"
DOWNLOADS="${DPC_DOWNLOADS:-$HOME/storage/downloads}"
ZIP="${1:-$(ls -t "$DOWNLOADS"/dpc-*repo*.zip 2>/dev/null | head -n 1 || true)}"
if [ -z "$ZIP" ] || [ ! -f "$ZIP" ]; then echo "No dpc-...-repo.zip found in $DOWNLOADS"; exit 1; fi
ZIP="$(cd "$(dirname "$ZIP")" && pwd)/$(basename "$ZIP")"
echo "Using: $ZIP"

gh auth status >/dev/null 2>&1 || { echo "Not logged in to GitHub yet. Run: gh auth login"; exit 1; }
gh auth setup-git
LOGIN="$(gh api user -q .login)"
ID="$(gh api user -q .id)"
if ! gh repo view "$LOGIN/$REPO" >/dev/null 2>&1; then
  echo "Creating the private repository $LOGIN/$REPO"
  gh repo create "$REPO" --private
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
gh repo clone "$LOGIN/$REPO" "$WORK/repo" -- --quiet
mkdir "$WORK/new"
unzip -q "$ZIP" -d "$WORK/new"
SRC="$WORK/new/dpc"
SCRIPT="$SRC/userscript/danbooru-profile-customizer.user.js"
[ -f "$SCRIPT" ] || { echo "This zip does not look like the project. Nothing was changed."; exit 1; }
VERSION="$(sed -n 's|^// @version[[:space:]]*||p' "$SCRIPT" | head -n 1 | tr -d '\r ')"

cd "$WORK/repo"
git rev-parse -q --verify HEAD >/dev/null || git symbolic-ref HEAD refs/heads/main
# the three code folders are replaced whole (so removed files disappear too); files you added elsewhere stay
rm -rf agent server userscript
cp -a "$SRC/." .
git add -A
# stop if a secret or a private note is about to be uploaded
BAD="$(git ls-files | grep -E '(^|/)(\.env(\.[^/]*)?|\.dev\.vars)$|(^|/)(FEEDBACK-|dpc-backup-)|(^|/)backups/' | grep -v '\.env\.example$' || true)"
if [ -n "$BAD" ]; then echo "Stopped. These must not be uploaded:"; echo "$BAD"; exit 1; fi
if git diff --cached --quiet; then echo "Nothing new: GitHub already has this."; exit 0; fi

git -c user.name="$LOGIN" -c user.email="$ID+$LOGIN@users.noreply.github.com" commit -q -m "v$VERSION"
git push -q -u origin HEAD
if ! git rev-parse -q --verify "refs/tags/v$VERSION" >/dev/null; then
  git tag "v$VERSION"
  git push -q origin "v$VERSION"
fi
echo "Done: https://github.com/$LOGIN/$REPO (version $VERSION)"
