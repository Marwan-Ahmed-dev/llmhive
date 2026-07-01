# Upstream Sync System

Automated weekly categorization + PR for pulling useful commits from
[tashfeenahmed/freellmapi](https://github.com/tashfeenahmed/freellmapi)
(our upstream) into this fork.

See [`process/general-plans/active/2026-07-01-upstream-sync-system.md`](../../process/general-plans/active/2026-07-01-upstream-sync-system.md)
for the design.

## How it works

Every **Monday at 06:00 UTC**, the GitHub Action at
`.github/workflows/sync-upstream.yml` runs and:

1. **Fetches** upstream
2. **Classifies** every new upstream commit into:
   - ✅ **Auto-merge** — safe, small, conventional, no risky files touched
   - 👀 **Review** — touches files we've diverged on (router, providers, crypto, etc.)
   - ⏭️ **Skip** — touches identity files (package.json name, Docker image, README branding)
3. **Merges** upstream/main into a sync branch (`sync/upstream-YYYY-MM-DD`)
4. **Runs tests** on the merged branch
5. **Opens a PR** with the categorized commit list + test status

If the merge has conflicts, the workflow opens an issue for manual triage
instead of a PR.

## Triggering manually

You can run the sync on demand from the Actions tab → "Sync from upstream"
→ "Run workflow". Choose the mode:

- **weekly** — commits since last sync (default)
- **full** — every upstream commit ever (useful for first-time sync)
- **dry-run** — classify and report, don't open a PR (useful for preview)

## Reading a sync PR

The PR description has three sections:

- ✅ **Auto-merge candidates** — small, safe commits. Merge if CI is green.
- 👀 **Needs your review** — commits touching your diverged areas. Read each
  one and decide if you want to apply it (the upstream feature may have been
  re-implemented in your fork already, or may need adaptation).
- ⏭️ **Skipped** — branding/identity changes we don't want. No action needed.

### How to merge a sync PR

If everything looks good and CI is green:

```bash
gh pr merge <PR-NUMBER> --squash
```

Or use the GitHub UI's "Merge pull request" button.

### How to apply a "review" commit manually

```bash
# From your fork's main branch
git checkout main
git pull origin main

# Cherry-pick the specific commit from upstream
git cherry-pick <full-sha>

# Resolve any conflicts, commit, push
git push origin main
```

## Handling conflicts

If the workflow opens an issue instead of a PR (merge had conflicts):

1. Read [`conflict-recovery.md`](./conflict-recovery.md) for the full procedure
2. Run the workflow in `dry-run` mode to see what would be categorized
3. Manually resolve conflicts on a fresh branch
4. Re-run the workflow in `weekly` mode to confirm it's clean

## Local testing

You can test the filter without GitHub Actions:

```bash
# Make sure upstream is fetched
git fetch upstream

# Run the filter
node scripts/sync-upstream/filter.mjs --mode dry-run --output .sync/test.json

# Inspect the output
cat .sync/test.json | jq '.counts'
cat .sync/test.json | jq '.auto[].subject'
cat .sync/test.json | jq '.review[] | {sha: .sha[0:7], subject, reasons}'
```

## Configuration

The risky / off-limits file lists are at the top of `filter.mjs`:

- `RISKY_FILES` — always go to REVIEW
- `IDENTITY_FILES` — always SKIP
- `REVIEW_FILES` — even small test changes go to REVIEW

Edit these if your fork's divergence changes.

## Rollback

If a sync PR introduces a regression:

```bash
# Find the merge commit
git log --merges --oneline -10

# Revert it
git revert -m 1 <merge-sha>

# Push
git push origin main
```

Then open an issue describing what went wrong so the filter can be tuned.

## Future: more intelligence

Things this system doesn't do yet (intentionally, to keep it simple):

- Auto-resolve trivial conflicts (whitespace, import order)
- Detect commits that have been effectively re-implemented in our fork (e.g., "we already did this in Phase 1.3")
- Bidirectional sync (we don't push back to upstream — that's PR contributions, not sync)
- Per-file conflict prediction (e.g., "this commit touches the same 5 lines as your Phase 1 work")

Add these when the basic system proves itself.