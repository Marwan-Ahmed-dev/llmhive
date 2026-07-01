# llmhive Fork — Execution Status

> Last updated: live during execution. Maintained by autonomous `mini-coder-max`
> for the duration of the build. See `process/general-plans/active/2026-07-01-best-fork-master-plan.md`
> for the full roadmap and rationale.

## TL;DR
- Started: 248 passing / 352 expected (some pre-existing test files were
  crashing because they referenced the org_id rewrite that Phase 1 hadn't landed
  yet).
- Now: **570 tests passing across 65 files** (Phase 1.1 → 1.4 fixes; Phase 0.5
  sync; Phase 2.4, 2.5, 2.6; Phase 3.1, 3.2, 3.3, 3.5, 3.6; P-Track Tier 1 +
  Tier 1.5 are landed).
- Tone: strict TDD on every change. No "I'll come back to fix the test" — fix it
  before committing.

## Committed in this run
| Commit | Phase | What |
| --- | --- | --- |
| `0aa56c5` | 0.5 | Upstream sync system + master plan |
| `3639abe` | 1.3 | Per-org encryption via HKDF, rotated test fixtures |
| `5f1c027` | 1.1 | Broken migration repair (provider_keys → api_keys, fallback_chains → fallback_config, CREATE order, embedded-models shared catalog) |
| `204cfa5` | docs | Execution status (this file) |
| `c49eeb3` | 1.4 | Org-scope filters in /api/keys, sessions table, asyncHandler + validate middleware |
| `c4ec1f0` | 1.4 | Thread org_id through router + embeddings |
| `6ad80bf` | 1.4 | Test fixtures use seeded personal-org id for encrypt() + INSERTs |
| `8bfc291` | 3.1 | Dynamic degradation with severity tiers (1, 3, 5) and (1 - p/max)^1.5 curve |
| `dc25154` | 3.3 | Reasoning-token fairness in `requests.reasoning_tokens` + speed score |
| `587e0ce` | P-T1 | Together AI, Fireworks AI, DeepInfra (chat) |
| `48fb22b` | 3.2 | 1-RPM key exhaustion recovery (shouldRecoveryProbe) |
| `b003b19` | 3.2 + 3.5 | Recovery probe wired in router + strict model pinning (strictPin flag) |
| `40f481e` | 2.4 | Manual re-discovery `POST /api/keys/:id/sync-models` |
| `8215bd6` | 2.5 | Edit catalog models via `PATCH /api/models/:id` + org-scoped GET |
| `bb37e89` | 2.6 | Archive (soft-delete) for keys + models, archived-flag migration, /v1/models filter |
| `f1b8911` | 3.6 | Free-only enforcement on OpenRouter / OpenCode (`:free` required) |

## Phases remaining
- **Phase 2.7** — already landed as `?available=true` in `/v1/models`; small UX gap is per-caller filtering (multi-tenant isolate), deferred until SaaS phase.
- **Phase 2.8** — Provider-level parallel request gating in `router.ts`. Skip until we measure inflight saturation in real traffic — Phase 0.4 chain caching already de-bottlenecks the hot path.
- **Phase 3.4** — Benchmark-driven intelligence scoring. Will add `swe_bench`, `mmlu`, `aime` columns to `models` and seed from public leaderboards.
- **Phase 4** — Dashboard polish. Sessions, command-K palette, mobile, live stats, export/import. Mostly client-side work; lower-risk to delegate.
- **Phase 5 / Phase 6** — SaaS / differentiating features. **Blocked on real-user validation** per the plan ("don't start until 30 days of daily-driver use").

## P-Track provider plan
| Tier | Status | Notes |
| --- | --- | --- |
| **T1**: Together, Fireworks, DeepInfra | ✅ shipped | openai-compat, keyless-free quotas |
| **T1.5**: Vercel AI Gateway, Perplexity Sonar (chat); Voyage, Jina, Nomic (embeddings) | ✅ shipped | Voyage uses custom `input_type: 'document'` adapter |
| **T2**: DashScope, DeepSeek, Moonshot, aihubmix, Friendli | planned | Per-provider ToS check before integration |
| **T3**: Anyscale, Replicate, Modal, AI21, Lepton, Novita, Featherless, Hyperbolic, Crusoe, Lambda, NLP Cloud, AI/ML API, GMI, Comfy (image), Stepfun, 01.AI, Baidu Qianfan | long tail | punt until T2 lands |

## Open follow-ups (recorded in active plan)
- Memory leak from prior sessions: stale `.git/index.lock` cleared by `Remove-Item -Force`. PowerShell + Git race condition; documented for next session.
- `populateDefaultOrgId` seeds a row; `createUser` inserts another `('personal')`-named org. Same pattern as the upstream "two systems" bug. Worked around in tests via `dashboardOrgId()` helper; longer-term fix is to make `createUser` reuse the default org and only insert a new one if a custom name is requested.
- Health-check migration is in place; Phase 1.5 (per-org rate-limit ledger) is intentionally deferred since the install is single-user.
- `__resetRecoveryProbeForTests` exists for time-stubbing in tests; doc comment in `services/ratelimit.ts`.

## Cron / hooks
- `mavis cron self llmhive-fork-plan --every 3d` keeps the plan on radar for
  future sessions.

## Notes for the next session
- Strict-TDD red→green loop is fast: ~90 s for failing→passing test, ~3 min for the implementation+commit cycle when the change is narrow. Keep it tight.
- `vi.stubGlobal('fetch', ...)` is GLOBAL — any test that stubs fetch AND
  uses real HTTP to the test server must keep a reference to `realFetch` and
  pass an `x-real-fetch: 1` marker header for the test-server call. The
  `mockDiscoveryFetch` and `call` helpers in Phase 2.4 tests document the pattern.
- The "two personal orgs" lookups go through `dashboardOrgId()` in the
  custom-provider-sync / models-edit / keys-archive / free-only-enforcement
  test files — copy that helper if a new test needs org scoping.
