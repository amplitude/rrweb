# Releasing rrweb

The `Release` workflow uses **Lerna** in fixed-versioning mode for public workspace packages, including `@amplitude/rrdom`, `@amplitude/rrdom-nodejs` and `@amplitude/rrvideo`.

## Triggering a release

Open the [`Release` workflow](https://github.com/amplitude/rrweb/actions/workflows/release.yml) → "Run workflow" → pick a `releaseType`:

| Type         | Branch required | What it does                                                                                                     |
| ------------ | --------------- | ---------------------------------------------------------------------------------------------------------------- |
| `release`    | `master`        | Bump versions via conventional commits, push commit + tag, publish to npm under `latest`, create GitHub Release. |
| `prerelease` | `alpha`         | Bump to `X.Y.Z-alpha.N`, push commit + tag, publish to npm under `alpha`.                                        |
| `dry-run`    | any             | Compute the next version locally without pushing or publishing. Use to preview what `release` would do.          |

The `authorize` job checks the branch ref and actor (write permission required). A dry run uses a separate read-only job outside `npm-release`. It previews versions, not deployment approvals.

For a real release, expect two jobs subject to `npm-release` approvals:

1. **Version and pack** installs, builds and runs the no-browser tests. Only the Version step receives the deploy key. After versioning, `scripts/pack-packages.sh` runs `pnpm pack` in dependency order so `workspace:` ranges become registry versions.
2. **Publish tarballs** downloads the same run's `release-packages` artifact. Only this job has `id-token: write`. The pinned npm CLI publishes the tarballs with provenance and lifecycle scripts disabled, without installing the workspace.

To rehearse packaging locally after `pnpm build:all`, run `bash scripts/test-release-packages.sh`. It checks package order, dependency ranges, both dist-tags and partial recovery with a stub registry.

### `skipVersion` (recovery)

If only publication failed, retry the failed publish job while its artifact is available (seven days). If the version commit and tag landed but the artifact is unavailable, confirm the selected branch still points at that commit, then dispatch the same release type with `skipVersion: true`. This rebuilds and packs without running the Version step. The publisher skips exact versions already on npm and stops on unexpected registry errors. It does not recreate a missing GitHub Release.

## Prerelease lifecycle

Keep `npm-release` limited to `master` until a repository admin restricts creation of `alpha`, applies the same review, deletion and force-push protections as `master`, and verifies the release identity can push version commits. Only then add `alpha` as a selected deployment branch.

Have a release maintainer provision the protected `alpha` branch from `master`. Keep it between cycles and sync from `master` by pull request. Merge changes into `alpha` by pull request, dispatch `prerelease` there, then promote by pull request from `alpha` to `master` and dispatch `release` on `master`.

Consumers install the latest prerelease with `npm install @amplitude/rrweb@alpha`.

## Release infrastructure

### Administrator checklist

These settings are managed outside the workflow. Verify them before releasing:

- In GitHub, configure `npm-release` with **Selected branches and tags**. Select only the approved branch names above as **branches**, not tags. Require reviewers and prevent self-review.
- Keep `DEPLOY_KEY` only in that environment, with no repository-level copy. Verify the registered write-enabled release key and ruleset permissions for each enabled branch. Checkout must not persist credentials.
- In npm, check the trusted publisher of **every** package listed by `pnpm exec lerna list --no-private`. Each must specify `amplitude/rrweb`, workflow `release.yml` and environment `npm-release`. Repeat when adding packages.
- Keep a dated record of the configuration, rotation and successful release run in the private release checklist. Never include secret values.

### Rotating the deploy key

```sh
# 1. Generate a new ed25519 keypair (no passphrase; required for CI).
KEYDIR=$(mktemp -d)
ssh-keygen -t ed25519 -C "rrweb-release@amplitude" -f "$KEYDIR/key" -N "" -q

# 2. Add the new public key as a deploy key (write enabled).
NEW_KEY_ID=$(gh api repos/amplitude/rrweb/keys -X POST \
  -f title='rrweb release deploy key' \
  -f key="$(cat $KEYDIR/key.pub)" \
  -F read_only=false --jq '.id')
echo "New deploy key id: $NEW_KEY_ID"

# 3. Replace the DEPLOY_KEY Actions secret in the npm-release environment.
gh secret set DEPLOY_KEY --env npm-release --repo amplitude/rrweb < "$KEYDIR/key"

# 4. Securely delete the local private key. GitHub now holds both halves.
shred -u "$KEYDIR/key" 2>/dev/null || rm -P "$KEYDIR/key"
rm "$KEYDIR/key.pub" && rmdir "$KEYDIR"

# 5. Delete the OLD deploy key from the repo.
gh api repos/amplitude/rrweb/keys/<OLD_KEY_ID> -X DELETE
```

Confirm the previous key has been revoked and recheck the administrator checklist after rotation.

## Troubleshooting

### `GH013: Changes must be made through a pull request`

The deploy key isn't bypassing the ruleset. Check, in order:

1. `DEPLOY_KEY` secret exists in the `npm-release` environment (`gh secret list --env npm-release --repo amplitude/rrweb`).
2. The Version step receives `DEPLOY_KEY` and uses SSH for the version push.
3. The selected branch's ruleset permits the approved release identity to push the version commit.
4. The deploy key has write access (`read_only: false` in `gh api repos/amplitude/rrweb/keys`).

### Lerna says "No changed packages to version"

No commits since the last tag carry a conventional `feat:` / `fix:` / `perf:` (or anything that produces a version bump under conventional commits). Add such a commit (typically a real change rather than a placeholder) and re-run.

### Wrong base version (e.g., starts from `1.0.0` when current is `2.x`)

Lerna reads `version` from `lerna.json`. Confirm it matches the latest published version (`npm view @amplitude/rrweb version`). If `lerna.json` and npm/git tags disagree, update `lerna.json` and commit before triggering the workflow.

### Tag pushed but no GitHub Release / npm publish

Check the Version step and compare tagged package versions with the npm registry. Follow the recovery procedure above for missing uploads. If the GitHub Release itself is missing, have a maintainer reconcile it with the existing tag separately.

### `lerna version` reports uncommitted changes

Build hooks regenerate tracked `tsconfig.json` project references. Check the "Reset working tree" step before Version and confirm no generated files remain tracked as changes.

### `npm publish` fails with `E404 Not found`

OIDC trusted publishing isn't reaching the registry. npm publishing for this repo is configured to use [OIDC trusted publishing](https://docs.npmjs.com/trusted-publishers) (SR-3110, PR #89) — no static NPM_TOKEN should be in the publish flow. Common causes:

1. **`actions/setup-node` writes a poisoned `.npmrc`.** When configured with `registry-url:`, setup-node writes `_authToken=${NODE_AUTH_TOKEN}`. If an authToken is present (even a placeholder or stale value), npm uses it instead of attempting OIDC, and the registry returns 404. Confirm `actions/setup-node` does **not** set `registry-url:` and Publish steps do **not** set `NODE_AUTH_TOKEN`.

2. **The publish tool bundles an old `libnpmpublish`.** `libnpmpublish` 9.x and earlier only support OIDC for _provenance generation_, not for _auth_. OIDC trusted-publisher token exchange was added in libnpmpublish 11.x (shipped with npm 11.5.1+). Lerna 8.2.4 bundles libnpmpublish 9.x — that's why this repo publishes via `scripts/publish-packages.sh` (shells out to the npm CLI, which has the full OIDC auth flow) rather than `lerna publish`.

Confirm in `release.yml`:

- `actions/setup-node` does NOT set `registry-url:`
- Publish steps do NOT set `NODE_AUTH_TOKEN`
- `id-token: write` is in `permissions:` (so the OIDC token is available)
- `--provenance` is passed to `npm publish` in the publisher script
- Publish uses the npm CLI (via `scripts/publish-packages.sh`), not `lerna publish`
