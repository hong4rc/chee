---
name: release
description: Release a new version of the Chee Chrome extension to GitHub and the Chrome Web Store — bump, changelog, tag, push one tag, watch the publish workflow, fix store key or listing failures. Triggers on: release, cut a release, ship a new version, publish to Chrome Web Store, push the tag, release failed, invalid_grant, refresh token expired. NOT for: making store screenshots or promo tiles (use store-images), editing code, or writing the store description.
argument-hint: "[patch|minor|major]"
---

Release the Chee extension. `$ARGUMENTS` may force the bump (`patch`, `minor`, `major`); otherwise release-it picks it from Conventional Commits (`feat` → minor, `fix` → patch).

**Pushing a `v*` tag publishes to the Chrome Web Store with `--auto-publish`.** Confirm with the user before Step 4 every time, even if they approved an earlier release.

## Step 1: Preflight

- `git status -sb` must be clean and `main` level with `origin/main`.
- `npm run lint && npm test`. Do not release on failures.
- `git log --oneline $(git describe --tags --abbrev=0)..HEAD`: if there is no `feat`/`fix`/`perf` commit, there is nothing for users. Say so and stop unless the user insists.
- Ask whether a version is already **pending review** in the store dashboard. A new upload replaces it and restarts the review.

## Step 2: Bump, changelog, build, commit, tag (local only)

```bash
npx release-it $ARGUMENTS --ci --no-git.push
```

release-it **pushes by default**, so `--no-git.push` is required here. Hooks sync `static/manifest.json` (`scripts/sync-manifest-version.js`) and run `npm run build`. Result: commit `chore: release vX.Y.Z` and annotated tag `vX.Y.Z`, local only.

## Step 3: Check the build

Ask the user to load `dist/` in `chrome://extensions` and try what the release fixes. Report anything you could not verify yourself.

## Step 4: Push the single tag (publishes)

```bash
git push origin main vX.Y.Z
```

Never `git push --tags`: old local tags were rewritten during a history rewrite and differ from GitHub. A plain push is rejected; a forced one reruns the publish workflow for every old version.

## Step 5: Watch the workflow

```bash
id=$(gh run list --workflow=release.yml -L 1 --json databaseId -q '.[0].databaseId')
gh run watch "$id" --exit-status --interval 10
```

`release.yml` ("Release and Publish") runs `npm run pack`, creates the GitHub Release with the `CHANGELOG.md` section and the zip, then runs `chrome-webstore-upload upload --auto-publish`. On failure read only the failed step: `gh run view "$id" --log-failed`. Never print secret values.

| Error in the upload step | Cause | Fix |
|---|---|---|
| `invalid_grant` | `CWS_REFRESH_TOKEN` expired (unused 6 months, or OAuth app back in "Testing") | Step 6, then `gh run rerun "$id" --failed` |
| `Publish condition not met: At least one screenshot or video is required` | Upload succeeded, listing has no screenshot | Run the `store-images` skill; user uploads images and presses **Submit for review** in the dashboard. No rerun needed |
| Version already exists / must be higher | That version was already uploaded | Submit from the dashboard, or release a new patch |

## Step 6: Renew store keys (user does this; never paste values into chat)

Secrets: `EXTENSION_ID`, `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`. Check dates with `gh secret list` (names and dates only).

1. Google Cloud Console → APIs & Services → Credentials (https://console.cloud.google.com/apis/credentials), signed in with the account that owns the store item, in the project holding the Desktop OAuth client for the Chrome Web Store API. Existing secrets cannot be shown again: **Add secret** and copy it.
2. Google Auth Platform → Audience (https://console.cloud.google.com/auth/audience): publishing status must stay **In production**, or tokens die after 7 days. Ignore the "requires verification" banner.
3. In the user's own terminal: `npx chrome-webstore-upload-keys`, sign in with the account that owns the store item, accept the "unverified app" screen (Advanced → Go to chee). It prints the refresh token (`1//…`).
4. `gh secret set CWS_CLIENT_SECRET` and `gh secret set CWS_REFRESH_TOKEN` in the user's terminal, or edit at https://github.com/hong4rc/chee/settings/secrets/actions.
5. Confirm with `gh secret list` that both dates changed.

Manual fallback with no keys: `npm run pack`, then upload `chee-vX.Y.Z.zip` on the item's **Package** page in the Chrome Web Store Developer Dashboard (https://chrome.google.com/webstore/devconsole).

## Step 7: Report

Version, GitHub Release link, workflow result, and whether the store shows **Pending review**. Store review takes hours to days. Remind the user the store description must match what the code does: Google can take the item down for a misleading listing.
