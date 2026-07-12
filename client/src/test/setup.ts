// R7 (2026-07-12) — global test setup. Loaded once per test file by
// vitest.config.ts's `setupFiles` entry.
//
// What goes here:
//  - Importing @testing-library/jest-dom registers its matchers
//    (toBeInTheDocument, toHaveTextContent, toHaveValue, etc.) on
//    Vitest's expect(). This is the standard pattern for RTL with vitest.
//  - Anything else that's a true global concern (polyfills, jsdom
//    extensions) can go here too.
//
// What does NOT go here:
//  - Per-test mocks. Those live in the test file.
//  - Component-specific imports. Tests import what they need.

import '@testing-library/jest-dom/vitest'

// jsdom doesn't ship a real `fetch` polyfill by default. Most of our
// components go through `apiFetch` (lib/api.ts) which calls global fetch.
// Tests that need a fetch should mock it via vi.spyOn(global, 'fetch') or
// MSW — we don't polyfill here on purpose so missing fetch is loud, not
// silent.

// jsdom doesn't implement `structuredClone` in some test environments.
// Vitest's jsdom environment is recent enough to have it; if any test
// hits a structuredClone error, polyfill it here.
