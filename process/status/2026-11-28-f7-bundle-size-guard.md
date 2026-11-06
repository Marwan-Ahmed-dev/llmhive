# F7 — bundle size guard (2026-11-28)

**Goal:** Catch dashboard bundle bloat in CI instead of discovering it
from a slow dashboard.

**Result:** A zero-dependency script that fails the build when the
gzipped bundle grows more than 5%, wired into a new CI job.

---

## The problem

The dashboard ships as a single JS chunk — currently **1,382,351 bytes
raw / ~396 KB gzipped** — and nothing in the pipeline noticed when a PR
quietly added 200 KB to it. Vite prints a chunk-size warning that
scrolls past in CI and is never enforced.

## The guard

`scripts/check-bundle-size.mjs` — `node:zlib` + `node:fs` only, **no new
dependencies**.

Three decisions worth naming:

**Gzip, not raw.** That is what a user downloads. A 5% raw growth can
be a 30% gzip growth if the added code is high-entropy (a new dependency
with inline base64, say), and vice versa.

**Per extension, not just a total.** A CSS explosion can hide behind a
shrinking JS chunk in the total, and vice versa. Both are regressions a
user feels. The total is reported but never gates on its own — the
per-group checks already catch any real regression.

**Aggregated by extension, never by filename.** Asset names are
content-hashed (`index-BwD0qVPF.js`), so comparing per-file sizes would
flag every single build.

## The baseline

`client/bundle-baseline.json` (committed):

| Group | Gzipped | Files |
|---|---|---|
| JavaScript | 396.5 KB | 1 |
| CSS | 15.0 KB | 1 |
| Fonts | 150.3 KB | 11 |
| **Total** | **561.7 KB** | 13 |

## The gate can actually fail

A check that cannot fail is worthless. Verified by halving the
baseline's JavaScript figure:

```
  JavaScript     396.5 KB  was   198.2 KB  +100.0% FAIL
  CSS             15.0 KB  was    15.0 KB  +0.0%
  Fonts          150.3 KB  was   150.3 KB  +0.0%
  Total          561.7 KB  was   561.7 KB  +0.0%

Bundle grew 100.0% (JavaScript) — over the 5% threshold. If the growth
is intentional, run `npm run check:bundle:update` and commit the new
baseline.
::error title=Bundle size regression::Bundle grew 100.0% (JavaScript) ...
```

Exit code 1, and the `::error` annotation renders on the PR diff. Note
the total row correctly stayed at +0.0% while the JavaScript row
failed — the growing group cannot hide behind the total.

## CI

A new `bundle-size` job in `.github/workflows/ci.yml`:

```yaml
  bundle-size:
    name: Bundle size
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22', cache: 'npm' }
      - run: npm install
      - run: npm run build:client
      - run: npm run check:bundle
```

Pinned to Node 22 — the same major the baseline was generated with — so
a zlib version difference between Node releases can't cause a spurious
failure. Confirmed empirically: the job passed on the runner.

Scripts: `npm run check:bundle` and `npm run check:bundle:update` (the
latter accepts an intentional growth and rewrites the baseline). README
documents both.

## Regression guard

`server/src/__tests__/deploy/deploy-templates.test.ts` gained 4 specs:

- the guard exists and is wired into the root scripts and CI
- the baseline is committed with the expected groups
- the script aggregates by extension and gates on the gzipped size
- it exits 1 with a CI annotation on a regression

---

## Verification

| Check | Result |
|---|---|
| Guard on the current build | ✅ within budget |
| Guard with a halved baseline | ✅ correctly exits 1 with the annotation |
| Guard on GitHub Actions | ✅ **"Bundle size" passed in 1m19s** |
| Full CI run | ✅ `CI_EXIT=0` — Node 20 ✓, Node 22 ✓, E2E ✓ (18 passed), Bundle size ✓ |
| Server tests | 129 files passed |
| Deploy contract tests | 44 passed / 0 failed |
