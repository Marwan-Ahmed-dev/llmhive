import { test, expect } from '@playwright/test'

/**
 * F6 (2026-11-05) — the first-run setup + login flow.
 *
 * This is the flow every fresh deployment goes through: the operator
 * opens the dashboard, sees "create your account", sets a password, and
 * lands in the app. If any of that breaks, the deployment is unusable
 * and the operator has no way to tell why.
 *
 * The suite runs against a throwaway database (DATABASE_PATH in
 * playwright.config.ts), so `needsSetup` is true on a fresh run and the
 * setup path is reachable.
 */

const EMAIL = 'e2e-owner@example.com'
const PASSWORD = 'e2e-password-1234'

test.describe('first-run setup and login', () => {
  test('a fresh instance reports that it needs setup', async ({ request }) => {
    const res = await request.get('/api/auth/status')
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body.needsSetup).toBe(true)
    expect(body.authenticated).toBe(false)
  })

  test('the dashboard shows the setup form to an unauthenticated visitor', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: /create.*account|set.*up/i }).first()).toBeVisible()
  })

  test('setup creates the owner account and returns a session token', async ({ request }) => {
    const res = await request.post('/api/auth/setup', {
      data: { email: EMAIL, password: PASSWORD },
    })
    expect(res.status()).toBe(201)
    const body = await res.json()
    expect(body.token).toBeTruthy()
    expect(body.email).toBe(EMAIL)
  })

  test('the session token authenticates against the API', async ({ request }) => {
    const setup = await request.post('/api/auth/login', {
      data: { email: EMAIL, password: PASSWORD },
    })
    expect(setup.status()).toBe(200)
    const { token } = await setup.json()

    // The dashboard session token gates /api/* (requireAuth). The /v1/*
    // proxy has its own auth — the unified API key — so the session token
    // is NOT accepted there. Using the wrong one here would test nothing.
    const res = await request.get('/api/keys', {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(res.status()).toBe(200)
  })

  test('setup cannot be run twice', async ({ request }) => {
    const res = await request.post('/api/auth/setup', {
      data: { email: 'someone-else@example.com', password: 'another-password-1234' },
    })
    // 409 — the dashboard is already claimed.
    expect(res.status()).toBe(409)
  })

  test('login rejects a wrong password', async ({ request }) => {
    const res = await request.post('/api/auth/login', {
      data: { email: EMAIL, password: 'wrong-password-9999' },
    })
    expect(res.status()).toBe(401)
  })

  test('an authenticated visitor sees the real dashboard', async ({ page, request }) => {
    const login = await request.post('/api/auth/login', {
      data: { email: EMAIL, password: PASSWORD },
    })
    expect(login.status()).toBe(200)
    const { token } = await login.json()

    // The dashboard reads its session token from localStorage.
    await page.goto('/')
    await page.evaluate((t) => {
      window.localStorage.setItem('freellmapi_dashboard_token', t)
    }, token)
    await page.reload()

    // The app shell, not the login form.
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible()
    // `exact: true` matters: "Keys" also matches "Paid keys", "View all
    // keys" and the dashboard card "Keys Manage your provider API".
    await expect(page.getByRole('link', { name: 'Keys', exact: true })).toBeVisible()
  })

  test('a bad session token is cleared and the user is sent back to the gate', async ({
    page,
  }) => {
    await page.goto('/')
    await page.evaluate(() => {
      window.localStorage.setItem('freellmapi_dashboard_token', 'not-a-real-token')
    })
    await page.reload()
    // The client clears the bad token on the 401 and shows the gate.
    await expect(page.getByRole('button', { name: /sign in|create account/i }).first()).toBeVisible()
  })
})
