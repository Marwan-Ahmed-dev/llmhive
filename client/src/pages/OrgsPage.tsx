// Phase 4.2 — Organizations page.
//
// Reads the new Phase 1.6 endpoints (`/api/orgs`, `/api/orgs/:id/members`,
// `/api/orgs/:id/invitations`, `/api/orgs/:id/audit`) and renders them
// as one tabbed page. The operator picks the org from the header
// (defaults to the first org they belong to) and the tabs switch
// without a route change. Owner-only actions (invite, change role,
// archive custom provider) are gated by the user's role on the
// current org.
//
// Toasts: every mutation calls useToast().success/error so the
// operator sees the result without staring at the network panel.

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Users, Mail, ScrollText, Plus, X } from 'lucide-react'
import { apiFetch, getToken } from '@/lib/api'
import { useToast } from '@/components/toast'

interface Org {
  id: number
  name: string
  role: 'owner' | 'admin' | 'member' | 'viewer'
  createdAt: string
}

interface Member {
  id: number
  userId: number
  email: string
  role: 'owner' | 'admin' | 'member' | 'viewer'
}

interface Invitation {
  id: number
  email: string
  role: 'admin' | 'member' | 'viewer'
  expiresAt: string
  invitedBy: number
}

interface AuditEntry {
  id: number
  action: string
  actor: number
  targetType: string | null
  targetId: string | null
  before: unknown
  after: unknown
  createdAt: string
}

type Tab = 'members' | 'invitations' | 'audit'

export default function OrgsPage() {
  const [selectedOrgId, setSelectedOrgId] = useState<number | null>(null)
  const [tab, setTab] = useState<Tab>('members')
  const queryClient = useQueryClient()
  const toast = useToast()
  const token = getToken()

  const orgsQ = useQuery({
    queryKey: ['orgs'],
    queryFn: () => apiFetch<{ orgs: Org[] }>('/api/orgs'),
    enabled: !!token,
  })

  const effectiveOrgId = selectedOrgId ?? orgsQ.data?.orgs[0]?.id ?? null

  const membersQ = useQuery({
    queryKey: ['org-members', effectiveOrgId],
    queryFn: () => apiFetch<{ members: Member[] }>(`/api/orgs/${effectiveOrgId}/members`),
    enabled: !!effectiveOrgId,
  })

  const invitesQ = useQuery({
    queryKey: ['org-invites', effectiveOrgId],
    queryFn: () => apiFetch<{ invitations: Invitation[] }>(`/api/orgs/${effectiveOrgId}/invitations`),
    enabled: !!effectiveOrgId && tab === 'invitations',
  })

  const auditQ = useQuery({
    queryKey: ['org-audit', effectiveOrgId],
    queryFn: () => apiFetch<{ entries: AuditEntry[] }>(`/api/orgs/${effectiveOrgId}/audit`),
    enabled: !!effectiveOrgId && tab === 'audit',
  })

  const createInviteM = useMutation({
    mutationFn: (body: { email: string; role: 'admin' | 'member' | 'viewer' }) =>
      apiFetch<{ invitation: Invitation & { token: string; url: string } }>(
        `/api/orgs/${effectiveOrgId}/invitations`,
        { method: 'POST', body: JSON.stringify(body) },
      ),
    onSuccess: (data) => {
      toast.success('Invitation created', `${data.invitation.email} as ${data.invitation.role}. Share: ${window.location.origin}${data.invitation.url}`)
      queryClient.invalidateQueries({ queryKey: ['org-invites', effectiveOrgId] })
    },
    onError: (e) => toast.error('Failed to create invite', (e as Error).message),
  })

  const cancelInviteM = useMutation({
    mutationFn: (inviteId: number) =>
      apiFetch(`/api/orgs/${effectiveOrgId}/invitations/${inviteId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Invitation cancelled')
      queryClient.invalidateQueries({ queryKey: ['org-invites', effectiveOrgId] })
    },
    onError: (e) => toast.error('Failed to cancel', (e as Error).message),
  })

  if (!token) {
    return <div className="text-muted-foreground">Sign in to view organizations.</div>
  }

  if (orgsQ.isLoading) {
    return <div className="text-muted-foreground">Loading organizations…</div>
  }

  if (orgsQ.error) {
    return <div className="text-red-500">Failed to load: {(orgsQ.error as Error).message}</div>
  }

  const orgs = orgsQ.data?.orgs ?? []
  const currentOrg = orgs.find((o) => o.id === effectiveOrgId)
  const isAdmin = currentOrg?.role === 'admin' || currentOrg?.role === 'owner'

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Organizations</h1>
          <p className="text-sm text-muted-foreground">
            Multi-user membership, invitations, and audit log.
          </p>
        </div>
        {orgs.length > 1 ? (
          <select
            value={effectiveOrgId ?? ''}
            onChange={(e) => setSelectedOrgId(Number(e.target.value))}
            className="h-9 rounded-md border border-border bg-background px-3 text-sm"
            data-testid="org-switcher"
          >
            {orgs.map((o) => (
              <option key={o.id} value={o.id}>{o.name} ({o.role})</option>
            ))}
          </select>
        ) : null}
      </header>

      {currentOrg ? (
        <div className="text-sm text-muted-foreground">
          Viewing <span className="text-foreground font-medium">{currentOrg.name}</span> as <span className="text-foreground font-medium">{currentOrg.role}</span>.
        </div>
      ) : null}

      {/* Tab strip */}
      <div className="flex gap-1 border-b border-border" role="tablist">
        <TabButton active={tab === 'members'} onClick={() => setTab('members')} icon={<Users className="h-4 w-4" />}>
          Members
        </TabButton>
        <TabButton active={tab === 'invitations'} onClick={() => setTab('invitations')} icon={<Mail className="h-4 w-4" />}>
          Invitations
        </TabButton>
        <TabButton active={tab === 'audit'} onClick={() => setTab('audit')} icon={<ScrollText className="h-4 w-4" />}>
          Audit log
        </TabButton>
      </div>

      {tab === 'members' ? (
        <MembersTab
          isLoading={membersQ.isLoading}
          members={membersQ.data?.members ?? []}
          error={membersQ.error as Error | null}
          currentUserId={currentOrg?.role ? -1 : 0}
        />
      ) : null}

      {tab === 'invitations' ? (
        <InvitationsTab
          isAdmin={isAdmin}
          isLoading={invitesQ.isLoading}
          invitations={invitesQ.data?.invitations ?? []}
          error={invitesQ.error as Error | null}
          onCreate={(email, role) => createInviteM.mutate({ email, role })}
          onCancel={(id) => cancelInviteM.mutate(id)}
          isSubmitting={createInviteM.isPending}
        />
      ) : null}

      {tab === 'audit' ? (
        <AuditTab
          isLoading={auditQ.isLoading}
          entries={auditQ.data?.entries ?? []}
          error={auditQ.error as Error | null}
        />
      ) : null}
    </div>
  )
}

function TabButton({ active, onClick, children, icon }: { active: boolean; onClick: () => void; children: React.ReactNode; icon: React.ReactNode }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={[
        'flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 -mb-px',
        active ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
      ].join(' ')}
    >
      {icon}
      {children}
    </button>
  )
}

function MembersTab({ isLoading, members, error }: { isLoading: boolean; members: Member[]; error: Error | null; currentUserId: number }) {
  if (isLoading) return <div className="text-muted-foreground text-sm">Loading…</div>
  if (error) return <div className="text-red-500 text-sm">{error.message}</div>
  if (members.length === 0) return <div className="text-sm text-muted-foreground">No members.</div>
  return (
    <div className="rounded-md border border-border overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-muted-foreground text-xs uppercase tracking-wider">
          <tr>
            <th className="text-left px-4 py-2">Email</th>
            <th className="text-left px-4 py-2">Role</th>
            <th className="text-left px-4 py-2">User ID</th>
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.id} className="border-t border-border">
              <td className="px-4 py-2 font-mono text-xs">{m.email}</td>
              <td className="px-4 py-2">
                <RoleBadge role={m.role} />
              </td>
              <td className="px-4 py-2 text-muted-foreground">#{m.userId}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function InvitationsTab({
  isAdmin, isLoading, invitations, error, onCreate, onCancel, isSubmitting,
}: {
  isAdmin: boolean
  isLoading: boolean
  invitations: Invitation[]
  error: Error | null
  onCreate: (email: string, role: 'admin' | 'member' | 'viewer') => void
  onCancel: (id: number) => void
  isSubmitting: boolean
}) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'admin' | 'member' | 'viewer'>('member')

  return (
    <div className="space-y-4">
      {isAdmin ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (email.trim()) {
              onCreate(email.trim(), role)
              setEmail('')
            }
          }}
          className="flex items-end gap-2 p-4 rounded-md border border-border bg-muted/30"
        >
          <div className="flex-1">
            <label htmlFor="invite-email" className="block text-xs text-muted-foreground mb-1">Email</label>
            <input
              id="invite-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="teammate@example.com"
              className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm"
              data-testid="invite-email"
            />
          </div>
          <div>
            <label htmlFor="invite-role" className="block text-xs text-muted-foreground mb-1">Role</label>
            <select
              id="invite-role"
              value={role}
              onChange={(e) => setRole(e.target.value as any)}
              className="h-9 rounded-md border border-border bg-background px-3 text-sm"
            >
              <option value="viewer">viewer</option>
              <option value="member">member</option>
              <option value="admin">admin</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={isSubmitting}
            className="h-9 inline-flex items-center gap-1.5 rounded-md bg-foreground text-background px-3 text-sm font-medium disabled:opacity-50"
            data-testid="invite-submit"
          >
            <Plus className="h-3.5 w-3.5" />
            {isSubmitting ? 'Creating…' : 'Send invite'}
          </button>
        </form>
      ) : (
        <div className="text-sm text-muted-foreground italic">Only admins and owners can create invitations.</div>
      )}

      {isLoading ? <div className="text-muted-foreground text-sm">Loading…</div>
        : error ? <div className="text-red-500 text-sm">{error.message}</div>
        : invitations.length === 0 ? <div className="text-sm text-muted-foreground">No pending invitations.</div>
        : (
          <ul className="space-y-2">
            {invitations.map((inv) => (
              <li key={inv.id} className="flex items-center gap-3 p-3 rounded-md border border-border bg-card">
                <Mail className="h-4 w-4 text-muted-foreground shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-mono truncate">{inv.email}</div>
                  <div className="text-xs text-muted-foreground">
                    <RoleBadge role={inv.role} /> · expires {new Date(inv.expiresAt).toLocaleDateString()}
                  </div>
                </div>
                {isAdmin ? (
                  <button
                    type="button"
                    onClick={() => onCancel(inv.id)}
                    className="text-muted-foreground hover:text-red-500"
                    aria-label={`Cancel invitation for ${inv.email}`}
                  >
                    <X className="h-4 w-4" />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}

function AuditTab({ isLoading, entries, error }: { isLoading: boolean; entries: AuditEntry[]; error: Error | null }) {
  if (isLoading) return <div className="text-muted-foreground text-sm">Loading…</div>
  if (error) return <div className="text-red-500 text-sm">{error.message}</div>
  if (entries.length === 0) return <div className="text-sm text-muted-foreground">No audit events yet.</div>
  return (
    <ol className="space-y-2">
      {entries.map((e) => (
        <li key={e.id} className="flex items-start gap-3 p-3 rounded-md border border-border bg-card text-sm">
          <ScrollText className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <code className="font-mono text-xs px-1.5 py-0.5 rounded bg-muted">{e.action}</code>
              {e.targetType ? <span className="text-xs text-muted-foreground">on {e.targetType}{e.targetId ? ` ${e.targetId}` : ''}</span> : null}
            </div>
            {e.after ? (
              <pre className="mt-1 text-xs text-muted-foreground font-mono whitespace-pre-wrap break-all">
                {JSON.stringify(e.after, null, 0)}
              </pre>
            ) : null}
          </div>
          <time className="text-xs text-muted-foreground shrink-0">{new Date(e.createdAt).toLocaleString()}</time>
        </li>
      ))}
    </ol>
  )
}

function RoleBadge({ role }: { role: 'owner' | 'admin' | 'member' | 'viewer' }) {
  const tone = role === 'owner' ? 'bg-foreground text-background'
    : role === 'admin' ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
    : role === 'member' ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
    : 'bg-muted text-muted-foreground'
  return <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono uppercase tracking-wider ${tone}`}>{role}</span>
}
