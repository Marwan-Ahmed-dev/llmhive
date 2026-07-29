# Session Status — 2026-07-29 — Plan files refresh

## TL;DR
Rewrote both plan files in `process/general-plans/active/` to match the
actual state of the repo. They had drifted badly — every "next step" the
user picked from them in this session was already committed. The new
versions are honest about what's shipped, what's left, and where the
remaining work lives.

**No code changes, no behavior change.** Pure documentation refresh.

## Why this happened

This session shipped 3 commits (K1 flake fix, L1 cross-encoder re-ranker,
Phase 1.4a org-scoped /v1/models). After each one, the user picked the
"next slice" from the plan files. Twice in a row the picked item was
already done:

- **Phase 1.4** (auth middleware repo filter) — most of it landed in
  `6d27b4d` + `c4ec1f0` + `c49eeb3`. The only fresh piece was 1.4a
  (the `available` flag org-scoping), shipped as `bb8e198`.
- **Phase 1.5** (per-org rate-limit ledger) — fully shipped in `741ab42`
  with 5 regression tests in `ratelimit-per-org.test.ts`. Nothing to do.
- **R1+R2** (delete dead /api/premium) — fully shipped in `13336c7` with
  regression test `premium-removed.test.ts`. Nothing to do.

When the user tried to pick the 4th item and the same thing happened, the
lesson was clear: **the plan files were the bottleneck, not the code.**

## What changed

### `2026-07-01-best-fork-master-plan.md` (rewritten)
- Was: 280 lines, mostly about phases 0-6 with everything in `[ ]` (pending)
  boxes and a stale "Phase 1.4 in flight" note from 2026-07-01
- Now: 280 lines, executive summary — every phase marked ✅ with commit
  SHA references, §10 is the actual remaining backlog, §11/12 are the
  open decisions + workflow

### `2026-07-12-comprehensive-roadmap.md` (heavily updated)
- Header refreshed with the 2026-07-29 status
- New §0 with a current-state table + per-section status (R1-R10, Phases A-G)
- Concrete backlog at the bottom of §0 with effort estimates
- §10 "Execution order" replaced: original Sessions 1-11 are all done; new
  Sessions 12-17+ are the actual remaining work
- "Refresh log" at the end captures what changed in this update

### Status per section (this file)
| Section | Status |
|---|---|
| §1 R1, R2 | ✅ Done (13336c7) |
| §1 R3 | ✅ Done (87fd1b2) |
| §1 R4 | 🟡 Pending — see master plan §10 |
| §1 R5 | ✅ Done (4d104e3) |
| §1 R6 | 🟡 Partial — page-level skeletons added in Phase 11; per-route loading.tsx still pending |
| §1 R7 | 🟡 Partial — Vitest + RTL set up; 5 test files for key components only |
| §1 R8 | 🟡 Pending (off-limits; needs user approval) |
| §1 R9 | ✅ Done (parallel-gate reads `PARALLEL_GATE_DEFAULT` env) |
| §1 R10 | 🟡 Pending — no CORS test yet |
| §2 Phase A | ✅ Done (A.1, A.2, A.3, A.4, A.5) |
| §3 Phase B | 🟡 Mostly done (B1-B8 in part; B2, B4, B9 uncertain) |
| §4 Phase C | 🟡 Mostly done (C1, C2, C4 done; C3, C5, C6, C7, C8 uncertain) |
| §5 Phase D | ✅ Done (D1, D2, D3, D4) |
| §6 Phase E | ✅ Done (E1, E2, E3) |
| §7 Phase F | 🟡 Partial (F1, F5 done; F2, F3, F6-F10 pending) |
| §8 Phase G | 🚧 Gated (license-key activation done in Phase 12; Stripe + landing deferred) |

## What this session didn't change

- No code, no test, no schema, no config. Pure docs.
- Both plan files preserve their original design content (§1-§7 detail
  sections, appendices) so future sessions can still find the design
  intent for any remaining item.
- The 2026-07-12 file's "Last updated" footer now says
  "Design updated: 2026-07-12. Status refreshed: 2026-07-29" so the
  next reader can tell at a glance which is which.

## What's the actual remaining backlog

Cross-referenced from both files:

**Small (~1.5 h):**
- M-SSE: GET /mcp streamable-HTTP SSE (45 min) — last post-F7 item
- R4: `createUser` reuses default org id 1 (15 min)
- R10: CORS test (15 min)

**Medium (~1-2 days):**
- RAG UI: new `/dashboard/rag` page (1-2 h) — gives L1 its first UI consumer
- R6: per-route loading.tsx / error.tsx (2-3 h)
- R7: client tests for AuthGate, Sidebar, CommandPalette, LiveStats, Toast (4-6 h)
- C5: per-key weight override (1-2 days)
- C6: TPM/RPM forecast (½ day)

**Large (~1 week):**
- C7: `auto:race` strategy (2-3 days)
- C8: PII redaction middleware (1-2 days)
- F2: one-click deploys (1-2 days)
- F3: Docker compose with Ollama sidecar (½ day)
- F6: E2E tests with Playwright (1-2 days)
- F7: bundle analyzer in CI (½ day)
- F9: Termux install guide (½ day)
- F10: GitHub Action badge (5 min)

**Gated (do not start):**
- §8 SaaS gate — Stripe + landing page, per the original plan
- F8: real docs site — 1 week, defer to after validation

## Lesson to remember

> **When a plan file is the source of truth for "what's next", it has
> to be updated the same session a phase ships.** Otherwise the next
> session picks from a stale list, ships something that was already
> done, and the user has to spend a turn re-orienting.

The previous cadence (ship a phase → write a status doc) was good for
the receiving end (other sessions read the status docs). But the
PLANNING files were the silent casualty. Fix: each status doc should
include a one-line "update the plan file" step that updates the
corresponding `[ ]` → `[x]` checkbox with a commit SHA, OR re-prioritizes
the backlog. That keeps the plan and the code in lockstep.

Added a memory entry for this so future sessions don't repeat the drift.
