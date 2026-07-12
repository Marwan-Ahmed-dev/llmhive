import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '@/i18n'
import { ProviderGroup } from '@/components/provider-group'
import type { ApiKey } from '@freellmapi/shared/types'

afterEach(() => cleanup())

// Phase A.2 (2026-07-12): ProviderGroup tests. The component wires the
// per-platform Switch, the health badge filter, the per-group search,
// and the row list. It is the only piece of stateful UI in the keys
// list — KeyRow and KeyHealthBadge are presentational.

const baseKey: ApiKey = {
  id: 1,
  platform: 'groq',
  label: 'laptop',
  maskedKey: 'gsk_…a3b',
  status: 'healthy',
  enabled: true,
  createdAt: '2026-07-12T00:00:00Z',
  lastCheckedAt: '2026-07-12T00:00:00Z',
}

function renderGroup(over: { keys?: ApiKey[] } = {}) {
  const onTogglePlatform = vi.fn()
  const onSaveLabel = vi.fn()
  const onRecheck = vi.fn()
  const onDelete = vi.fn()
  const user = userEvent.setup()
  const utils = render(
    <MemoryRouter>
      <I18nProvider>
        <ProviderGroup
          platform="groq"
          label="Groq"
          signupUrl="https://console.groq.com/keys"
          keys={over.keys ?? [baseKey]}
          healthById={new Map()}
          anyEnabled
          onTogglePlatform={onTogglePlatform}
          onSaveLabel={onSaveLabel}
          onRecheck={onRecheck}
          onDelete={onDelete}
          recheckPending={false}
          deletePending={false}
          labelSavePending={false}
        />
      </I18nProvider>
    </MemoryRouter>,
  )
  return { ...utils, user, onTogglePlatform, onSaveLabel, onRecheck, onDelete }
}

describe('ProviderGroup', () => {
  it('renders the platform label and a "Get API key" link', () => {
    renderGroup()
    expect(screen.getByText('Groq')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /get api key/i })).toHaveAttribute('href', 'https://console.groq.com/keys')
  })

  it('fires onTogglePlatform when the Switch is clicked', async () => {
    const { user, onTogglePlatform } = renderGroup()
    const sw = screen.getByRole('switch', { name: /toggle groq on\/off/i })
    await user.click(sw)
    expect(onTogglePlatform).toHaveBeenCalledWith('groq', false)
  })

  it('shows a per-group search filter when there is more than one key', () => {
    renderGroup({ keys: [baseKey, { ...baseKey, id: 2, maskedKey: 'gsk_…f9d' }] })
    expect(screen.getByPlaceholderText(/filter by label/i)).toBeInTheDocument()
  })

  it('does not show the search filter for a single-key group', () => {
    renderGroup()
    expect(screen.queryByPlaceholderText(/filter by label/i)).not.toBeInTheDocument()
  })
})
