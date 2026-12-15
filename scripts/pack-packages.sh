#!/usr/bin/env bash
# Prepare tarballs after versioning. pnpm pack rewrites workspace: ranges to
# registry versions. Numeric prefixes preserve dependency order across jobs.
set -euo pipefail

out="${1:?Usage: pack-packages.sh OUTPUT_DIRECTORY}"
mkdir "$out"
out="$(realpath "$out")"

pnpm exec lerna list --json --toposort --no-private |
  jq -er 'to_entries[] | [.key, .value.location] | @tsv' |
  while IFS=$'\t' read -r index location; do
    printf -v file '%04d.tgz' "$index"
    pnpm --dir "$location" pack --out "$out/$file"
  done
