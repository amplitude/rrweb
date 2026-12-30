#!/usr/bin/env bash
# Publish only the tarballs from pack-packages.sh. No workspace install or build.
set -euo pipefail

dir="${1:?Usage: publish-packages.sh TARBALL_DIRECTORY latest|alpha}"
tag="${2:?Missing dist-tag}"
case "$tag" in
  latest|alpha) ;;
  *) echo "Unexpected dist-tag: $tag" >&2; exit 1 ;;
esac

shopt -s failglob
for file in "$dir"/*.tgz; do
  package=$(tar -xOf "$file" package/package.json | jq -er '
    select(.private != true and (.name | startswith("@amplitude/")) and .version)
    | .name + "@" + .version')

  # Partial publish recovery: only a missing version warrants a new upload.
  if result=$(npm view "$package" version --json); then
    echo "$package already published; skipping"
    continue
  fi
  jq -se 'length == 1 and .[0].error.code == "E404"' <<< "$result" >/dev/null || {
    echo "Cannot determine publication status of $package" >&2
    exit 1
  }
  echo "Publishing $package under $tag"
  npm publish "$file" --ignore-scripts --provenance --access public --tag "$tag"
done
