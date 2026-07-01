# Upstream Sync System — Design

**Status:** Spec + implementation
**Created:** 2026-07-01
**Owner:** Marwan-Ahmed-dev

---

## Goal

Automatically pull **useful** commits from `tashfeenahmed/freellmapi` (upstream) into `Marwan-Ahmed-dev/llmhive` (our fork) without:

- Manually reviewing every upstream commit
- Pulling breaking changes that conflict with our multi-user work
- Losing our own divergence

## Output

Every **Monday morning**, a sync PR appears with one of three shapes:

1. **Auto-merge candidate** — small, safe upstream commits that passed tests. Description lists them, CI is green, you click merge.
2. **Needs review** — upstream commits that touch files we've heavily modified or off-limits files. Description shows the diff + test status + conflict report.
3. **No-op** — nothing new upstream, the workflow reports "no upstream changes since last sync."

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│  GitHub Action: .github/workflows/sync-upstream.yml              │
│  Schedule: Monday 06:00 UTC + manual dispatch                   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  Step 1: Fetch upstream, compute ahead/behind                    │
│  - git fetch upstream                                            │
│  - List commits in upstream/main not in main                     │
│  - Write to JSON for next steps                                  │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  Step 2: Filter / categorize (scripts/sync-upstream/filter.mjs)  │
│  For each commit, classify as:                                   │
│   - AUTO_MERGE: safe, conventional, no conflict markers          │
│   - REVIEW:    touches risky files, large diffs, or our diverged │
│                areas (services/router.ts, providers/, db/migrations)│
│   - SKIP:      off-limits, branding-only, upstream identity      │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  Step 3: Build sync branch (scripts/sync-upstream/build-sync-pr) │
│  - branch: sync/upstream-YYYY-MM-DD                              │
│  - base: main (our fork's current main)                          │
│  - merge upstream/main into it (preserves all our work)          │
│  - run tests                                                     │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  Step 4: Open PR with categorized commit list + test status      │
│  - Title: "sync(upstream): YYYY-MM-DD — N auto, M review"        │
│  - Body: full categorized list, conflict report, test summary    │
│  - Labels: sync, upstream                                        │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│  Step 5: On persistent conflict (>3 attempts), open an issue     │
│  with the full conflicting diff for manual triage                │
└─────────────────────────────────────────────────────────────────┘
```

## Commit classification rules

### AUTO_MERGE (cherry-pick candidate)

A commit qualifies if **all** of these are true:
- Conventional commit message (`feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `chore`, `ci`, `build`)
- Diff size ≤ 200 lines
- Touches ≤ 5 files
- Doesn't touch any RISKY file (see below)
- Tests included or no test changes needed
- Not a revert of a commit we have
- No upstream "BREAKING CHANGE:" footer

### REVIEW (open PR but don't auto-cherry-pick)

A commit triggers review if **any** of these:
- Touches any RISKY file (see list)
- Diff size > 200 lines
- Conventional commit but breaks the chain (e.g., `feat(api)!:`)
- Touches our heavily-diverged areas: `services/router.ts`, `services/ratelimit.ts`, `lib/crypto.ts`, `providers/`, `db/migrations.ts`
- Modifies `package.json` (could change name/version/deps)
- Modifies `README.md` or `LICENSE` (branding)

### SKIP (don't merge, log only)

- Touches `package.json` field `name` (we want `llmhive`, not `freellmapi`)
- Touches `docker-compose.yml` image name
- Touches `Dockerfile` registry path
- Pure branding-only changes to README (upstream rebrand, not relevant to us)
- Touches CI files in a way that conflicts with our sync workflow

## RISKY files (always go to REVIEW, never auto-merge)

```
server/src/lib/crypto.ts          # Phase 1.3 diverged significantly
server/src/db/migrations/         # Applied migrations are immutable
server/src/db/migrations.ts       # Could add migrations we already have
server/src/services/router.ts     # Heavy Phase 1/2 work happening here
server/src/services/ratelimit.ts  # Heavy Phase 0.1 + 1.5 work
server/src/services/auth.ts       # Phase 1 work in flight
server/src/providers/*.ts         # Phase 2/3 work happening here
server/src/middleware/requireAuth.ts  # Phase 1.4 in flight
package.json                      # name field is identity
docker-compose.yml                # image name is identity
Dockerfile                        # registry path is identity
README.md                         # branding
LICENSE                           # we may want different license
.github/workflows/                # don't break our own workflow
```

## Implementation files

### `.github/workflows/sync-upstream.yml`
Scheduled workflow + manual dispatch. Runs the four steps above.

### `scripts/sync-upstream/filter.mjs`
Reads upstream commit log, classifies each, writes JSON output for next step.

### `scripts/sync-upstream/build-sync-pr.mjs`
Takes filtered JSON, creates sync branch, attempts merge, runs tests, opens PR.

### `scripts/sync-upstream/README.md`
Operator documentation: how to trigger, how to read the PR, how to recover from conflicts.

### `scripts/sync-upstream/conflict-recovery.md`
What to do when sync fails: manual merge procedure, how to bisect, how to skip a bad commit.

## PR description template

```markdown
## 🔄 Sync from upstream — YYYY-MM-DD

**Upstream:** tashfeenahmed/freellmapi @ `<sha>`
**Fork:** Marwan-Ahmed-dev/llmhive @ `<sha>`
**Behind by:** N commits

### ✅ Auto-merge candidates (N)
1. `<sha7>` `fix(router): ...` — by upstream author
2. `<sha7>` `perf(embeddings): ...` — by upstream author

### 👀 Needs your review (M)
1. `<sha7>` `feat(api): add image generation` — touches `providers/`, 450 lines
2. `<sha7>` `refactor(crypto): change KDF params` — touches off-limits `lib/crypto.ts`

### ⏭️ Skipped (K)
1. `<sha7>` `docs: update README branding` — branding only
2. `<sha7>` `chore: bump package version to 0.4.2` — version bump

### 🧪 Test status
- ✅ Server unit tests (48 files)
- ✅ Server integration tests
- ✅ Lint / typecheck
- ❌ Client typecheck (3 errors — see logs)

### 🤖 How to merge
- Click "Merge pull request" if all green
- For review-needed commits, apply manually or comment `apply <sha>` and the bot will retry
- For skipped, no action needed
```

## Failure modes & recovery

| Failure | Detection | Recovery |
|---|---|---|
| Upstream rewritten (force push) | sync finds divergent commits | Stop sync, alert via issue |
| Test failure after merge | CI red on sync PR | Auto-close PR, open issue with logs |
| Persistent conflict (3 runs) | Issue already open + new failure | Manual triage required |
| Our main moved during sync | Workflow race | Re-run, idempotent |
| Upstream deletes a file we modified | Conflict | Listed in PR, you resolve |
| Upstream renames a file | Git detects rename, may auto-resolve | Listed in PR |

## Cadence

- **Weekly auto-run:** Monday 06:00 UTC (low-traffic time, you see it when you start your day)
- **Manual trigger:** `workflow_dispatch` with mode choice (`weekly`, `full`, `dry-run`)
- **Dry-run mode:** classify commits, write report, don't open PR — useful before/after risky upstream merges

## Why not a fork-sync GitHub Action from the marketplace?

Those exist (like `gh-repo-sync` or `pull`, `actions/checkout`, etc.) but they're all-or-nothing. Our fork has diverged meaningfully, and we need **categorization** not bulk-merge. Custom is the right call.

## Why not cherry-pick instead of merge?

Merge preserves history (you see "merged commit X from upstream") and avoids rebase pain. Cherry-pick rewrites history in ways that make bisection harder. Merge wins.

## Rollback

If a sync PR introduces a regression:
1. Revert the merge commit (`git revert -m 1 <merge-sha>`)
2. Push to main
3. Open an issue describing what went wrong so the sync system can be tuned

## Future: bidirectional sync?

Out of scope. We don't push our commits back to upstream. If we wanted to, we'd file PRs against `tashfeenahmed/freellmapi` — that's the contribution path, not sync.