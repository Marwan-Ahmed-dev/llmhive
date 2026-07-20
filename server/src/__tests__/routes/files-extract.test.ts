import { describe, it, expect, beforeAll } from 'vitest';
import type { Express } from 'express';
import { createApp } from '../../app.js';
import { initDb, getDb, getUnifiedApiKey } from '../../db/index.js';

// Phase 11 Files (2026-07-12) -- file extraction endpoint.

async function post(app: Express, path: string, body: any) {
  const server = app.listen(0)
  const addr = server.address() as any
  const res = await fetch(`http://127.0.0.1:${addr.port}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  server.close()
  let json: any = null
  try { json = JSON.parse(text) } catch {}
  return { status: res.status, body: json }
}

describe('Files /v1/files/extract (Phase 11)', () => {
  let app: Express

  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64)
    initDb(':memory:')
    app = createApp()
    // ensure a key exists so the unified-key middleware accepts us
    const db = getDb()
    const orgId = (db.prepare("SELECT id FROM organizations WHERE name = 'personal' LIMIT 1").get() as { id: number } | undefined)?.id ?? 0
  })

  it('extracts plain text', async () => {
    const text = 'Hello, world!\nLine 2.'
    const { status, body } = await post(app, '/v1/files/extract', {
      name: 'hello.txt',
      contentBase64: Buffer.from(text, 'utf-8').toString('base64'),
    })
    expect(status).toBe(200)
    expect(body.text).toBe(text)
    expect(body.length).toBe(text.length)
  })

  it('extracts CSV as TSV by default', async () => {
    const csv = 'name,age\nAlice,30\nBob,25'
    const { status, body } = await post(app, '/v1/files/extract', {
      name: 'people.csv',
      contentBase64: Buffer.from(csv, 'utf-8').toString('base64'),
    })
    expect(status).toBe(200)
    expect(body.text).toContain('name\tage')
    expect(body.text).toContain('Alice\t30')
    expect(body.columns).toEqual(['name', 'age'])
  })

  it('extracts CSV as JSON when ?format=json', async () => {
    const csv = 'name,age\nAlice,30\nBob,25'
    const server = app.listen(0)
    const addr = server.address() as any
    const res = await fetch(`http://127.0.0.1:${addr.port}/v1/files/extract?format=json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getUnifiedApiKey()}` },
      body: JSON.stringify({ name: 'p.csv', contentBase64: Buffer.from(csv).toString('base64') }),
    })
    const body = await res.json()
    server.close()
    expect(res.status).toBe(200)
    expect(body.rows).toEqual([{ name: 'Alice', age: '30' }, { name: 'Bob', age: '25' }])
  })

  it('parses CSV with quoted fields containing commas', async () => {
    const csv = 'name,note\n"Doe, John","hello, world"'
    const { status, body } = await post(app, '/v1/files/extract', {
      name: 'q.csv',
      contentBase64: Buffer.from(csv).toString('base64'),
    })
    expect(status).toBe(200)
    expect(body.columns).toEqual(['name', 'note'])
    expect(body.rows[0]).toEqual(['Doe, John', 'hello, world'])
  })

  it('returns 400 when contentBase64 is missing', async () => {
    const { status } = await post(app, '/v1/files/extract', { name: 'x.txt' })
    expect(status).toBe(400)
  })

  it('returns 501 for PDF when pdf-parse is not installed', async () => {
    // We do not install pdf-parse in tests, so this should always 501.
    const { status, body } = await post(app, '/v1/files/extract', {
      name: 'doc.pdf',
      contentBase64: Buffer.from('%PDF-1.4 fake').toString('base64'),
    })
    if (status === 200) throw new Error(`expected 501 got 200: ${JSON.stringify(body)}`)
    expect(status).toBe(501)
    expect(body.error).toContain('pdf-parse')
  })

  it('returns 501 for XLSX when xlsx is not installed', async () => {
    const { status, body } = await post(app, '/v1/files/extract', {
      name: 'sheet.xlsx',
      contentBase64: Buffer.from('PK fake xlsx').toString('base64'),
    })
    if (status === 200) throw new Error(`expected 501 got 200: ${JSON.stringify(body)}`)
    expect(status).toBe(501)
    expect(body.error).toContain('xlsx')
  })

  it('rejects oversized payloads', async () => {
    const big = 'x'.repeat(21 * 1024 * 1024)
    const { status } = await post(app, '/v1/files/extract', {
      name: 'big.txt',
      contentBase64: Buffer.from(big).toString('base64'),
    })
    expect(status).toBe(413)
  })

  it('strips UTF-8 BOM from text files', async () => {
    const bom = Buffer.from([0xef, 0xbb, 0xbf])
    const body = Buffer.concat([bom, Buffer.from('hello')])
    const { status, body: respBody } = await post(app, '/v1/files/extract', {
      name: 'bom.txt',
      contentBase64: body.toString('base64'),
    })
    expect(status).toBe(200)
    expect(respBody.text).toBe('hello')
  })
})
