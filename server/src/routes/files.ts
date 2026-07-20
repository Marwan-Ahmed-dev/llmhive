// Phase 11 Files (2026-07-12) -- file extraction endpoint.
//
// Operators want to ask questions over their own files. The simplest
// useful shape is: an endpoint that accepts a file and returns the
// extracted text, ready to be POSTed to /v1/rag/documents or piped
// into a chat completion's system prompt.
//
// We support:
//   - text/*       : passthrough, char-decoded
//   - text/csv     : parse, return as TSV (or JSON if ?format=json)
//   - application/json: pretty-print
//   - application/pdf  : 501 Not Implemented (operator opts in to
//                        a PDF lib by installing `pdf-parse` -- the
//                        endpoint detects availability and acts)
//   - .xlsx / .xls       : same pattern, requires `xlsx`
//
// We deliberately don't add these as hard dependencies -- they're
// each ~1MB+ and most operators will only need one. The "if
// installed, use it" pattern keeps the proxy lean for the 80%
// that just wants text/csv.

import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';
import { sanitizeProviderErrorMessage } from '../lib/error-redaction.js';

export const filesRouter = Router();

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB

filesRouter.post('/extract', handle(async (req, res) => {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  // We accept either raw bytes with a content-type, or JSON { name, contentBase64 }.
  let bytes: Buffer
  let declaredName: string | null = null
  if (ct.startsWith('application/json')) {
    let body: any
    try { body = req.body } catch { body = null }
    if (!body || typeof body !== 'object' || typeof body.contentBase64 !== 'string') {
      res.status(400).json({ error: 'expected JSON { name, contentBase64 }' })
      return
    }
    bytes = Buffer.from(body.contentBase64, 'base64')
    declaredName = typeof body.name === 'string' ? body.name : null
  } else {
    // express.raw() would be needed for true raw bytes; the rest of
    // the proxy already mounted express.json() globally, so we have
    // to opt out for this route via a buffer middleware (see app.ts).
    // For now, we require JSON envelope so the request size cap
    // works cleanly with the existing body limit.
    res.status(415).json({
      error: 'Send as JSON: { name, contentBase64 } with content-type application/json.',
    })
    return
  }
  if (bytes.length > MAX_BYTES) {
    res.status(413).json({ error: `file too large (${bytes.length} > ${MAX_BYTES} bytes)` })
    return
  }
  // Detect kind by declared name first, then content-type. The name wins
  // so the operator can override (e.g. an .xlsx file POSTed with
  // application/json still gets parsed as a spreadsheet).
  const lowerName = (declaredName || '').toLowerCase()
  let kind: 'text' | 'json' | 'csv' | 'pdf' | 'xlsx'
  if (lowerName.endsWith('.csv')) kind = 'csv'
  else if (lowerName.endsWith('.json')) kind = 'json'
  else if (lowerName.endsWith('.pdf')) kind = 'pdf'
  else if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) kind = 'xlsx'
  else if (lowerName.endsWith('.txt') || lowerName.endsWith('.md')) kind = 'text'
  else if (ct.includes('csv')) kind = 'csv'
  else if (ct.includes('pdf')) kind = 'pdf'
  else if (ct.includes('json')) kind = 'json'
  else if (lowerName.endsWith('.tsv')) kind = 'csv' // close enough
  else kind = 'text' // default

  try {
    if (kind === 'text') return ok(res, extractText(bytes))
    if (kind === 'json') return ok(res, extractJson(bytes))
    if (kind === 'csv') return extractCsv(req, res, bytes)
    if (kind === 'pdf') return extractPdf(res, bytes)
    if (kind === 'xlsx') return extractXlsx(res, bytes)
    res.status(400).json({ error: `unsupported file kind: ${kind}` })
  } catch (err: any) {
    res.status(500).json({ error: sanitizeProviderErrorMessage(err?.message) ?? 'extract failed' })
  }
}))

function ok(res: Response, text: string) {
  res.json({ text, length: text.length })
}

function extractText(bytes: Buffer): string {
  // Strip BOM, then try utf-8 (most common). Fall back to latin1 so
  // weird encodings still produce *something*.
  const stripped = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
  try { return stripped.toString('utf-8') } catch { return stripped.toString('latin1') }
}

function extractJson(bytes: Buffer): string {
  const raw = extractText(bytes)
  try {
    const parsed = JSON.parse(raw)
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

// Minimal RFC 4180 CSV parser. Returns TSV by default, JSON if the
// caller asks for it (so a CSV upload becomes an array of row
// objects, which the dashboard can render as a table preview).
function extractCsv(req: Request, res: Response, bytes: Buffer): void {
  const format = (req.query.format as string) || 'tsv'
  const raw = extractText(bytes)
  const rows = parseCsv(raw)
  if (rows.length === 0) {
    res.json({ text: '', length: 0, rows: [] })
    return
  }
  const header = rows[0]
  if (format === 'json') {
    const objects = rows.slice(1).map((r) => {
      const o: Record<string, string> = {}
      header.forEach((h, i) => { o[h || `col_${i}`] = r[i] ?? '' })
      return o
    })
    res.json({ text: JSON.stringify(objects, null, 2), length: objects.length, columns: header, rows: objects })
    return
  }
  // TSV: header row + data rows, joined with newlines. Tabs inside
  // cells are escaped to spaces so the round-trip is safe.
  const tsv = [header, ...rows.slice(1)]
    .map((r) => r.map((c) => c.replace(/\t/g, ' ').replace(/\r?\n/g, ' ')).join('\t'))
    .join('\n')
  res.json({ text: tsv, length: tsv.length, columns: header, rows: rows.slice(1) })
}

function parseCsv(text: string): string[][] {
  // Tiny CSV parser. Handles quoted fields with embedded commas and
  // escaped quotes (""). Not a full RFC 4180 implementation (no
  // multi-line quoted fields, no custom delimiters) but enough for
  // the 95% case operators hit.
  const rows: string[][] = []
  let cur: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++ } else { inQuotes = false }
      } else {
        field += ch
      }
    } else {
      if (ch === '"') { inQuotes = true }
      else if (ch === ',') { cur.push(field); field = '' }
      else if (ch === '\n') { cur.push(field); rows.push(cur); cur = []; field = '' }
      else if (ch === '\r') { /* swallow */ }
      else { field += ch }
    }
  }
  if (field.length > 0 || cur.length > 0) { cur.push(field); rows.push(cur) }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''))
}

async function extractPdf(res: Response, _bytes: Buffer): Promise<void> {
  // Optional dependency: pdf-parse. If it's installed, use it; otherwise
  // tell the operator how to opt in.
  let mod: any
  try {
    mod = await import('pdf-parse' as any)
  } catch {
    res.status(501).json({
      error: 'PDF extraction needs the optional `pdf-parse` package. Install it on the server with: npm i pdf-parse',
    })
    return
  }
  const fn = mod.default ?? mod
  const out = await fn(_bytes)
  res.json({ text: out.text, length: out.text.length, pages: out.numpages })
}

async function extractXlsx(res: Response, _bytes: Buffer): Promise<void> {
  let mod: any
  try {
    mod = await import('xlsx' as any)
  } catch {
    res.status(501).json({
      error: 'XLSX extraction needs the optional `xlsx` package. Install it on the server with: npm i xlsx',
    })
    return
  }
  const XLSX = mod.default ?? mod
  const wb = XLSX.read(_bytes, { type: 'buffer' })
  const lines: string[] = []
  for (const sheet of wb.SheetNames) {
    lines.push(`# Sheet: ${sheet}`)
    const ws = wb.Sheets[sheet]
    const csv = XLSX.utils.sheet_to_csv(ws)
    lines.push(csv)
  }
  const text = lines.join('\n')
  res.json({ text, length: text.length, sheets: wb.SheetNames })
}
