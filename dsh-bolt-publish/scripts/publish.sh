#!/bin/sh
set -eu

message=${1:-}
if [ -z "$message" ]; then
	echo "Usage: publish.sh <commit-title> [--deploy]" >&2
	exit 2
fi

git add -A
if git diff --cached --quiet; then
	echo "No changes to commit; pushing the current branch."
else
	git commit -m "$message"
fi
git push

if [ "${2:-}" = "--deploy" ]; then
	make deploy
fi
