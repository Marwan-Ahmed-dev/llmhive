import { test, expect } from '@playwright/test'

/**
 * F6 (2026-11-05) — smoke tests for the deployed artefact.
 *
 * These are the checks a user makes in the first five seconds after
 * they deploy: does the server answer, does the dashboard load, does
 * the SPA fallback work, does the MCP server respond.
 */

test.describe('server + dashboard smoke', () => {
  test('the health endpoint answers', async ({ request }) => {
    const res = await request.get('/api/ping')
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body.status).toBe('ok')
    expect(typeof body.timestamp).toBe('string')
  })

  test('the dashboard shell is served at the root', async ({ page }) => {
    const res = await page.goto('/')
    expect(res?.status()).toBe(200)
    await expect(page.locator('#root')).toBeAttached()
    // The built index.html is what gets served; if the static assets
    // were missing the app would boot into a blank page.
    expect(await page.title()).not.toBe('')
  })

  test('the built dashboard bundle is actually loaded', async ({ page }) => {
    const scriptRequests: string[] = []
    page.on('request', (r) => {
      if (r.resourceType() === 'script') scriptRequests.push(r.url())
    })
    await page.goto('/')
    await page.waitForLoadState('networkidle')
    expect(scriptRequests.length).toBeGreaterThan(0)
    expect(scriptRequests.some((u) => u.includes('/assets/'))).toBe(true)
  })

  test('a deep dashboard route falls back to the SPA shell', async ({ page }) => {
    // /keys is a client-side route. The server must serve index.html
    // for it, not 404 — otherwise a page refresh on any dashboard URL
    // breaks in production.
    const res = await page.goto('/keys')
    expect(res?.status()).toBe(200)
    await expect(page.locator('#root')).toBeAttached()
  })

  test('an unknown route also falls back to the SPA shell', async ({ page }) => {
    const res = await page.goto('/definitely-not-a-real-route')
    expect(res?.status()).toBe(200)
    await expect(page.locator('#root')).toBeAttached()
  })

  test('the proxy endpoint rejects unauthenticated calls', async ({ request }) => {
    // 401 (not 500, not an HTML page) is the contract: the proxy is
    // reachable but gated.
    const res = await request.get('/v1/models')
    expect(res.status()).toBe(401)
  })

  test('the MCP server completes an initialize handshake', async ({ request }) => {
    const res = await request.post('/mcp', {
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05' },
      },
    })
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(body.jsonrpc).toBe('2.0')
    expect(body.result.serverInfo.name).toBe('llmhive')
  })

  test('the MCP server lists its tools', async ({ request }) => {
    const res = await request.post('/mcp', {
      data: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    })
    expect(res.status()).toBe(200)
    const body = await res.json()
    expect(Array.isArray(body.result.tools)).toBe(true)
    expect(body.result.tools.length).toBeGreaterThan(0)
  })

  test('the MCP streamable-HTTP SSE endpoint opens a text/event-stream', async ({ page }) => {
    // The stream is long-lived by design, so `response.text()` would
    // never resolve. Read the FIRST chunk through a streamed fetch and
    // then abort the request — which also exercises the server's
    // `req.on('close')` cleanup path.
    //
    // Navigate first: a relative URL needs an origin, and the page
    // fixture starts on about:blank.
    await page.goto('/')

    const result = await page.evaluate(async () => {
      const controller = new AbortController()
      const res = await fetch('/mcp', {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      })
      const headers = {
        status: res.status,
        contentType: res.headers.get('content-type') ?? '',
      }
      let firstChunk = ''
      const reader = res.body!.getReader()
      const { value } = await reader.read()
      firstChunk = new TextDecoder().decode(value)
      controller.abort()
      return { ...headers, firstChunk }
    })

    expect(result.status).toBe(200)
    expect(result.contentType).toContain('text/event-stream')
    // The hello event tells the client which server it is talking to.
    expect(result.firstChunk).toContain('event: message')
    expect(result.firstChunk).toContain('llmhive')
  })

  test('GET /mcp without the SSE accept header is a 405', async ({ request }) => {
    const res = await request.get('/mcp')
    expect(res.status()).toBe(405)
  })
})
