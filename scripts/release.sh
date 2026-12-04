#!/usr/bin/env bash
set -euo pipefail

# Standard Cat-Verse MCP App release script.
# Usage: ./scripts/release.sh <X.Y.Z> [--push]

RAW_VERSION="${1:-}"
PUSH_FLAG="${2:-}"
VERSION="${RAW_VERSION#v}"

if [[ ! "${VERSION}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Usage: $0 <X.Y.Z> [--push]" >&2
  exit 1
fi

TAG="v${VERSION}"
REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "${REPO_ROOT}"

if [[ "$(git branch --show-current)" != "main" ]]; then
  echo "Error: releases must be cut from 'main' branch." >&2
  exit 1
fi
if [[ -n "$(git status --porcelain)" ]]; then
  echo "Error: working tree is not clean. Commit or stash changes first." >&2
  exit 1
fi
if git rev-parse "${TAG}" >/dev/null 2>&1; then
  echo "Error: tag ${TAG} already exists." >&2
  exit 1
fi

node -e '
const fs = require("node:fs");
const ver = process.argv[1];
for (const file of ["plugin.json", "package.json"]) {
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  data.version = ver;
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
}
' "${VERSION}"

npm run build
npm test
agy plugin validate --strict .

git add -A
git commit -m "Release ${TAG}"
git tag -a "${TAG}" -m "Release ${TAG}"

if [[ "${PUSH_FLAG}" == "--push" ]]; then
  git push origin main "${TAG}"
else
  echo "Ready! Push to trigger GitHub release workflow:"
  echo "  git push origin main ${TAG}"
fi
