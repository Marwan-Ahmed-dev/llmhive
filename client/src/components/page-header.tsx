import type { ReactNode } from 'react'

// Page header — title + optional description + optional action row.
//
// Modern style: no hard border, no uppercase eyebrow. The title is
// the focus; the description is muted; the action row sits to the
// right on desktop and wraps below on mobile. The bottom margin
// (`mb-6`) gives the content a clear separation from the page body
// without a divider line cutting through the layout.

export function PageHeader({
  title,
  description,
  actions,
  divider = false,
}: {
  title: string
  description?: string
  actions?: ReactNode
  divider?: boolean
}) {
  return (
    <div
      className={`flex flex-wrap md:flex-nowrap items-start md:items-end justify-between gap-4 mb-6 ${
        divider ? 'pb-6 border-b' : ''
      }`}
    >
      <div className="min-w-0">
        <h1 className="text-2xl sm:text-[26px] font-semibold tracking-tight leading-tight">{title}</h1>
        {description && (
          <p className="text-sm text-muted-foreground mt-1.5 max-w-2xl">{description}</p>
        )}
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  )
}
