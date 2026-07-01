# Conflict Recovery — Upstream Sync

When the sync workflow opens an **issue** instead of a PR (because `git merge upstream/main` had conflicts), this is your recovery procedure.

## Why conflicts happen

Your fork has diverged from upstream. When upstream ships a commit that
touches the same lines you've modified, git can't auto-merge.

Common cases:
- Upstream fixes a bug in `services/router.ts` and you've also changed that file in Phase 0/1/2/3
- Upstream adds a new provider and you've added one too in P-Track
- Upstream updates `db/migrations.ts` and you've already added migrations
- Upstream renames something you also renamed

## Step-by-step recovery

### 1. Read the issue

The sync workflow opens an issue with label `sync,needs-manual-triage`. It
contains the workflow run URL. Click through and read the failure logs to
identify which file conflicted.

### 2. Inspect locally

```bash
# Make sure upstream is fresh
git fetch upstream

# See what upstream has that we don't
git log main..upstream/main --oneline

# See what files conflict
git merge-tree $(git merge-base main upstream/main) main upstream/main | grep -A1 "^changed in both"
```

### 3. Decide: merge or skip?

For each conflicting upstream commit, decide:

- **Take upstream's version** (they fixed something we missed)
- **Take our version** (we already fixed it differently in our fork)
- **Take both** (true merge, edit the file to combine)

### 4. Apply the chosen commits

#### Option A: Take upstream wholesale (loses our local changes to that file)

```bash
git checkout main
git pull origin main
git checkout --theirs path/to/conflicting/file
git commit -m "merge: take upstream's version of <file>"
```

#### Option B: Replay upstream commits one-by-one (preserves our history)

```bash
git checkout main

# For each upstream commit, in order:
git cherry-pick -x <sha>  # -x records the upstream SHA in our commit message

# Resolve conflicts when prompted:
#   - "git status" shows conflicted files
#   - Edit each file, removing <<<<<<< ======= >>>>>>> markers
#   - "git add <file>" to mark resolved
#   - "git cherry-pick --continue"
```

#### Option C: Rebase onto upstream (rewrites our history — risky if already pushed)

```bash
git checkout main
git rebase upstream/main

# Resolve conflicts as they arise
```

This is the cleanest result but rewrites commit SHAs, so anyone who has
cloned your fork will have issues. **Don't do this if you've already
pushed your multi-user work to GitHub.**

### 5. Test

```bash
npm install
npm run test -w server
npm run build
```

### 6. Push + close the issue

```bash
git push origin main
```

Then comment on the issue:

```
✅ Resolved manually. Merged upstream commits <sha1>, <sha2>, ... with conflict resolution in <file>. Closing.
```

And close it.

### 7. Re-run the sync workflow

Trigger the workflow manually (Actions → Sync from upstream → Run workflow)
to confirm it's clean now.

## Persistent conflicts

If the same conflict happens for 3+ consecutive weeks, you have a real
divergence problem. Options:

1. **Fork away** — drop the upstream entirely, treat your fork as standalone
2. **Selective sync** — only sync cherry-picks of specific commit ranges
3. **Aggressive rebase** — `git rebase upstream/main` (rewrites history)
4. **Upstream contribution** — push your multi-user work to upstream as a
   PR so you can rebase against their integration

For now, if conflicts persist: increase the filter's REVIEW threshold,
noting which files keep causing pain, and consider whether upstream's
changes are worth the maintenance cost.

## When to skip a commit entirely

Sometimes an upstream commit is just wrong for your fork:

- It reverts a feature you've intentionally added (multi-user)
- It changes the project name (we want `llmhive`, not `freellmapi`)
- It depends on a config that doesn't exist in your fork

Skip it:

```bash
git revert <upstream-sha>  # creates a "revert" commit on your main
git push origin main
```

The filter won't re-suggest the reverted commit (git knows it's gone).

## Common conflict patterns

| File | Why conflicts | How to resolve |
|---|---|---|
| `services/router.ts` | Heavy Phase 0/1/3 work happening | Take our version, port upstream's fix as a separate commit |
| `lib/crypto.ts` | Phase 1.3 diverged for HKDF | Take our version, manually port upstream's changes |
| `db/migrations.ts` | New migrations both added | Append upstream's migrations to ours (additive) |
| `package.json` | Identity + deps | Take `dependencies`/`devDependencies` from upstream, keep our `name` |
| `README.md` | Branding | Skip — keep our branding |

## Need more help?

If you've followed this doc and still can't resolve the conflict,
document the situation in the issue with:

1. The exact error from the workflow run logs
2. The conflicting files (`git diff --name-only --diff-filter=U`)
3. A snippet of the conflict markers (`<<<<<<<` etc.)

That gives enough context for someone to help, or for you to come back to
it later with fresh eyes.