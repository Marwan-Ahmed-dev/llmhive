import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import { UpdateBanner, UPDATE_DISMISS_KEY, type UpdateCheckResponse } from '@/components/update-banner'

const mockApiFetch = vi.fn()
let mockToken: string | null = 'test-token'

vi.mock('@/lib/api', () => ({
  apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  getToken: () => mockToken,
}))

function makePayload(overrides: Partial<UpdateCheckResponse> = {}): UpdateCheckResponse {
  return {
    currentVersion: '0.2.1',
    latestVersion: '0.3.0',
    updateAvailable: true,
    releaseUrl: 'https://github.com/Marwan-Ahmed-dev/llmhive/releases/tag/v0.3.0',
    releaseName: 'v0.3.0',
    releaseNotes: 'Bug fixes and improvements',
    publishedAt: '2026-12-23T00:00:00Z',
    checkedAt: '2026-12-23T00:00:00Z',
    source: 'release',
    updateCommand: 'curl -fsSL https://raw.githubusercontent.com/Marwan-Ahmed-dev/llmhive/main/scripts/install.sh | bash',
    disabled: false,
    ...overrides,
  }
}

function renderBanner() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, throwOnError: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <UpdateBanner />
      </I18nProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  mockToken = 'test-token'
  mockApiFetch.mockReset()
  localStorage.clear()
})

afterEach(() => {
  cleanup()
})

describe('UpdateBanner', () => {
  it('stays hidden when updateAvailable is false', async () => {
    mockApiFetch.mockResolvedValueOnce(makePayload({ updateAvailable: false, latestVersion: '0.2.1' }))
    renderBanner()
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('update-banner')).toBeNull()
  })

  it('renders versions, release link, and copy button when an update is available', async () => {
    mockApiFetch.mockResolvedValueOnce(makePayload())
    renderBanner()
    const banner = await screen.findByTestId('update-banner')
    expect(banner).toHaveTextContent('v0.3.0')
    expect(banner).toHaveTextContent('v0.2.1')
    expect(screen.getByRole('link', { name: /View release/i })).toHaveAttribute(
      'href',
      'https://github.com/Marwan-Ahmed-dev/llmhive/releases/tag/v0.3.0',
    )
    expect(screen.getByRole('button', { name: /Copy update command/i })).toBeInTheDocument()
  })

  it('persists dismiss per version and re-appears for a newer version', async () => {
    const user = userEvent.setup()
    mockApiFetch.mockResolvedValueOnce(makePayload({ latestVersion: '0.3.0' }))
    const { unmount } = renderBanner()
    await screen.findByTestId('update-banner')

    await user.click(screen.getByRole('button', { name: /Dismiss update notice/i }))
    expect(localStorage.getItem(UPDATE_DISMISS_KEY)).toBe('0.3.0')
    expect(screen.queryByTestId('update-banner')).toBeNull()
    unmount()

    // Same version stays hidden on remount
    mockApiFetch.mockResolvedValueOnce(makePayload({ latestVersion: '0.3.0' }))
    const second = renderBanner()
    await waitFor(() => expect(mockApiFetch).toHaveBeenCalledTimes(2))
    expect(screen.queryByTestId('update-banner')).toBeNull()
    second.unmount()

    // Newer version re-appears
    mockApiFetch.mockResolvedValueOnce(makePayload({ latestVersion: '0.3.1' }))
    renderBanner()
    const banner = await screen.findByTestId('update-banner')
    expect(banner).toHaveTextContent('v0.3.1')
  })
})
