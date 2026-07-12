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

// jsdom doesn't implement PointerEvent, which @base-ui/react's Switch
// component reads at click time. The Switch is a button underneath
// (role="switch"); we never use the pointer path in tests, but the
// click handler still references ownerWindow(...).PointerEvent at the
// top of its call. Polyfill a no-op PointerEvent so the click handler
// doesn't throw. This is the only base-ui/jsdom incompatibility that
// matters in our tests today; add more polyfills here if needed.
if (typeof globalThis.PointerEvent === 'undefined') {
  class PointerEventPolyfill extends MouseEvent {
    public pointerId: number
    public pointerType: string
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init)
      this.pointerId = init.pointerId ?? 0
      this.pointerType = init.pointerType ?? 'mouse'
    }
  }
  // Assign on both globalThis and window; @base-ui's Switch reads
  // ownerWindow(this).PointerEvent, which is window in jsdom.
  ;(globalThis as unknown as { PointerEvent: unknown }).PointerEvent = PointerEventPolyfill
  if (typeof globalThis.window === 'undefined') {
    Object.defineProperty(globalThis, 'window', { value: globalThis, writable: true })
  }
  ;(globalThis as { window: { PointerEvent: unknown } }).window.PointerEvent = PointerEventPolyfill
}
