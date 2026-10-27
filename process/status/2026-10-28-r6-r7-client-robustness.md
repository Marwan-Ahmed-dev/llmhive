# R6 + R7 — client robustness pass (2026-10-28)

**Goal:** Make the dashboard resilient when the API is remote and flaky
(the "completely usable globally" requirement) and cover the app shell
with tests, since every shell component is mounted app-wide.

**Result:** 2 commits shipped, 36 new client tests, 59/59 client tests
pass, 0 typecheck errors, full build green. One real a11y bug fixed.

---

## R6 — per-route loading + error boundaries (`f7335f5`)

### The problem

The dashboard had **75 `useQuery` calls and not one `throwOnError`**.

A failed fetch therefore rendered `undefined` data into the page. In
the best case that meant a blank screen; in the worst case a TypeError
that unmounted the entire React tree with no UI at all. For a
self-hosted proxy reached over the internet, a transient 502 during a
deploy meant the operator saw a white page and had no way back.

### What landed

| Piece | Purpose |
|---|---|
| `page-loading.tsx` | Shared route skeleton. `role="status"` + `aria-live="polite"`, visually-hidden label — a spinner alone tells a screen-reader user nothing. |
| `page-error.tsx` | Shared error card. `role="alert"`, surfaces the underlying message verbatim (the most common real failure is "the API returned 502"; the operator needs to tell a rate-limit apart from a bad key), optional retry button. |
| `error-boundary.tsx` | `ErrorBoundary` (class) catches render-time throws. `RouteBoundary` composes it with `Suspense`. |
| `App.tsx` | Every route element wrapped in `<RouteBoundary>`. A last-resort `<ErrorBoundary>` wraps `<Shell />` so a throw from the chrome can't blank the app either. |

### React Query v5 API notes (the v4 API no longer exists)

The first implementation imported `QueryErrorBoundary` from
`@tanstack/react-query` — **v5 removed that component**. It only
exports `QueryErrorResetBoundary` and the `useQueryErrorBoundary` /
`useQueryErrorResetBoundary` hooks. The import rendered nothing at all;
the new tests caught it before it could ship.

How v5 actually works:

- `useQuery` with `throwOnError: true` **throws during render**
  (`useBaseQuery.js` → `throw result.error`), so a plain class boundary
  catches query errors too — no dedicated component needed.
- `QueryErrorResetBoundary` supplies the "clear the cached error so the
  query re-fetches" mechanism. Without it, retrying would immediately
  re-throw the same cached error.

### Queries throw; mutations don't

`defaultOptions.queries.throwOnError = true` is set globally, but
**mutations keep their inline error handling** (`create.error`,
`addKey.isError`, toasts). Those are expected, recoverable, and already
rendered next to the form that caused them.

### The bug this nearly shipped

`LiveStats` (top bar) and `AuthGate` (app shell) are mounted **above**
the route boundary. With the global `throwOnError`, a transient 502 on
`/api/health/live` or `/api/auth/status` would throw during render and
blank the entire app — the exact failure mode R6 exists to prevent.

Both now set `throwOnError: false` explicitly, preserving their
documented behaviour:

- `LiveStats` degrades to "no indicator" (its own header comment says
  so).
- `AuthGate` renders its own "server unreachable" message.

A regression test pins the opt-out contract so a future edit that drops
it fails in CI rather than in production.

### Tests — `client/src/components/__tests__/route-boundary.test.tsx` (12)

- `PageLoading` renders a polite status region with the loading label
- `PageLoading` accepts a custom label
- `PageError` renders an alert region with the error message
- `PageError` shows the retry button only when `onRetry` is provided
- `ErrorBoundary` catches a render-time throw and shows the error card
- `ErrorBoundary` renders children when nothing throws
- `ErrorBoundary` "Try again" re-renders the children
- `RouteBoundary` renders children untouched when nothing fails
- `RouteBoundary` catches a failed query and shows the error card
- `RouteBoundary` retry re-runs the query and renders the content
- `RouteBoundary` catches a render-time throw from a page component
- A query with `throwOnError` disabled does not throw during render

### i18n

New `errors.*` strings (title, body, retry, reload, loading) in all
five locales: `en`, `zh-CN`, `fr`, `es`, `pt-BR`.

---

## R7 — shell component suite (`ccb90a4`)

### The problem

The app shell — auth gate, sidebar, command palette, live stats, toasts
— had **zero test coverage** even though every one of those components
is mounted app-wide. A regression in any of them breaks the whole UI,
not just one page.

### Tests — `client/src/components/__tests__/shell-components.test.tsx` (24)

**Toast (5)** — success renders title + description as `role=status`;
error renders as `role=alert`; multiple toasts stack; the close button
dismisses; `useToast` throws outside `<ToastProvider>`.

**CommandPalette (6)** — closed until Cmd/Ctrl+K; filters as you type;
no-matches message; closes on Escape; Enter selects and closes; first
option is `aria-selected`.

**Sidebar (4)** — navigation landmark with the main items; Escape closes
the mobile drawer; does *not* listen for Escape while closed; the
current route is `aria-current="page"`.

**AuthGate (5)** — renders children when authenticated; login form when
there's no session; setup form on a fresh install; server-unreachable
notice (not a generic error card, and does *not* throw) when the status
check fails; server error message when login fails.

**LiveStats (3)** — renders nothing without a session token; renders
inflight count + cache hit rate when signed in; degrades to no indicator
when the request fails (does *not* throw).

### Bug the tests surfaced (real, fixed)

`<aside aria-label="Primary navigation">` maps to the **`complementary`**
landmark, not `navigation` — the navigation landmark is the `<nav>`
inside it. The aside is now labelled "Sidebar" and the `<nav>` carries
"Primary navigation". Screen-reader users now get two correctly-named
landmarks instead of one mislabelled complementary region.

The AuthGate and LiveStats "does not throw" assertions double as the
regression guard for the R6 opt-out described above.

---

## Closing state

| Metric | Before | After |
|---|---|---|
| Client test files | 6 | 7 |
| Client tests | 35 | 59 |
| Client typecheck errors | 0 | 0 |
| Dashboard shell coverage | none | 5/5 components |
| Route error handling | none (blank page on failure) | error card + retry |
| Landmarks | 1 mislabelled | 2 correctly named |
| Server tests | 975 | 975 (unchanged) |
| Server typecheck errors | 0 | 0 |
| `npm run build` | green | green |

**Verified:** client 59/59, server 975/975, both typechecks 0 errors,
`npm run build` green (server tsc + client vite + www astro 17 pages).
