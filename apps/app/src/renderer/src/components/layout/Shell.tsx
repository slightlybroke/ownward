import type { ReactElement, ReactNode } from 'react'

interface ShellProps {
  children: ReactNode
}

/**
 * Application shell.
 *
 * Provides the base layout: title bar drag region, sidebar navigation slot,
 * and the main content area. The shell is intentionally minimal at this stage.
 */
export function Shell({ children }: ShellProps): ReactElement {
  return (
    <div className="flex h-full flex-col bg-[#141613] text-[#F5F5EF]">
      {/* Title bar â€” draggable, platform-aware */}
      <div
        className="drag-region flex h-10 shrink-0 items-center px-4"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div className="no-drag flex items-center gap-2" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          {/* Wordmark placeholder â€” replaced with SVG asset once font loading is confirmed */}
          <span
            className="text-sm font-semibold tracking-tight text-[#F5F5EF]"
            style={{ fontFamily: 'Inter Display, Inter, sans-serif' }}
          >
            ownward.
          </span>
        </div>
      </div>

      {/* Main content area */}
      <main className="flex flex-1 overflow-hidden">{children}</main>
    </div>
  )
}
