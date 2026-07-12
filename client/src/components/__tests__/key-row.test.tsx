import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { KeyRow } from '@/components/key-row'
import type { ApiKey } from '@freellmapi/shared/types'

afterEach(() => cleanup())

// Phase A.2 (2026-07-12): KeyRow tests. Each row holds its own state for
// label editing, delete confirmation, error expansion, and key emphasis.

const baseKey: ApiKey = {
  id: 1,
  platform: 'groq',
  label: 'my laptop',
  maskedKey: 'gsk_…a3b',
  status: 'healthy',
  enabled: true,
  createdAt: '2026-07-12T00:00:00Z',
  lastCheckedAt: '2026-07-12T00:00:00Z',
}

function renderRow(over: Partial<ApiKey> = {}, healthOverrides: any = {}) {
  const onSaveLabel = vi.fn()
  const onRecheck = vi.fn()
  const onDelete = vi.fn()
  const user = userEvent.setup()
  const utils = render(
    <KeyRow
      apiKey={{ ...baseKey, ...over }}
      health={healthOverrides}
      onSaveLabel={onSaveLabel}
      onRecheck={onRecheck}
      onDelete={onDelete}
      recheckPending={false}
      deletePending={false}
      labelSavePending={false}
    />,
  )
  return { ...utils, user, onSaveLabel, onRecheck, onDelete }
}

describe('KeyRow', () => {
  it('renders the masked key and the label', () => {
    renderRow()
    expect(screen.getByText('my laptop')).toBeInTheDocument()
    expect(screen.getByText('gsk_…a3b')).toBeInTheDocument()
  })

  it('renders the status text', () => {
    renderRow({}, { status: 'healthy', lastCheckedAt: '2026-07-12T00:00:00Z' })
    // The word "healthy" appears in both the status dot's title and the
    // status text. Use the status text container specifically.
    expect(screen.getByText(/^healthy$/i)).toBeInTheDocument()
  })

  it('fires onRecheck when the rotate icon is clicked', async () => {
    const { user, onRecheck } = renderRow()
    await user.click(screen.getByRole('button', { name: /re-check/i }))
    expect(onRecheck).toHaveBeenCalledWith(1)
  })

  it('fires onDelete on the first click, requires confirm on the second', async () => {
    const { user, onDelete } = renderRow()
    // First click — sets the confirm state.
    await user.click(screen.getByRole('button', { name: /^delete$/i }))
    expect(onDelete).not.toHaveBeenCalled()
    // Second click — actually deletes.
    await user.click(screen.getByRole('button', { name: /confirm delete/i }))
    expect(onDelete).toHaveBeenCalledWith(1)
  })

  it('enters edit mode on the pencil click, fires onSaveLabel on Enter', async () => {
    const { user, onSaveLabel } = renderRow()
    await user.click(screen.getByRole('button', { name: /edit label/i }))
    const input = screen.getByRole('textbox') as HTMLInputElement
    expect(input.value).toBe('my laptop')
    await user.clear(input)
    await user.type(input, 'new label')
    await user.keyboard('{Enter}')
    expect(onSaveLabel).toHaveBeenCalledWith(1, 'new label')
  })

  it('expands the error detail when the status dot is clicked', async () => {
    const { user } = renderRow(
      { status: 'invalid' },
      { status: 'invalid', lastCheckedAt: '2026-07-12T00:00:00Z', lastError: 'HTTP 401: invalid api key' },
    )
    expect(screen.queryByText('HTTP 401')).not.toBeInTheDocument()
    const dot = screen.getByRole('button', { name: /toggle error details/i })
    await user.click(dot)
    expect(screen.getByText(/HTTP 401/)).toBeInTheDocument()
  })
})
