#!/usr/bin/env bash
# Run after pnpm build:all. Use the real workspace, but never contact npm.
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
dir="$tmp/packages"
bash scripts/pack-packages.sh "$dir" > /dev/null

pnpm exec lerna list --json --toposort --no-private |
  jq -r '.[] | .name + "@" + .version' > "$tmp/expected"
for file in "$dir"/*.tgz; do
  manifest=$(tar -xOf "$file" package/package.json)
  main=$(jq -er '.main' <<< "$manifest")
  tar -tzf "$file" "package/${main#./}" > /dev/null
  jq -er '
    select(.private != true)
    | select([.dependencies[]?, .peerDependencies[]?, .optionalDependencies[]?]
      | all(startswith("workspace:") | not))
    | .name + "@" + .version' <<< "$manifest"
done > "$tmp/actual"
diff -u "$tmp/expected" "$tmp/actual"

# Model a partial publish: only the first two packages are missing.
cat > "$tmp/npm" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  view)
    if [[ -n "${REGISTRY_ERROR:-}" ]]; then
      echo '{"error":{"code":"E503"}}'
      exit 1
    fi
    if [[ "$2" == "$FIRST" || "$2" == "$SECOND" ]]; then
      echo '{"error":{"code":"E404"}}'
      exit 1
    fi
    ;;
  publish) echo "$*" >> "$LOG" ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$tmp/npm"
mapfile -t packages < "$tmp/expected"
export FIRST="${packages[0]}" SECOND="${packages[1]}" LOG="$tmp/log"
export PATH="$tmp:$PATH"
for tag in latest alpha; do
  : > "$LOG"
  bash scripts/publish-packages.sh "$dir" "$tag"
  diff -u "$LOG" - <<EOF
publish $dir/0000.tgz --ignore-scripts --provenance --access public --tag $tag
publish $dir/0001.tgz --ignore-scripts --provenance --access public --tag $tag
EOF
done

: > "$LOG"
if REGISTRY_ERROR=1 bash scripts/publish-packages.sh "$dir" latest 2>"$tmp/error"; then
  echo "Expected a failed registry lookup to stop publishing" >&2
  exit 1
fi
[[ $(<"$tmp/error") == "Cannot determine publication status of $FIRST" ]]
test ! -s "$LOG"
