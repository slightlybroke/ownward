import type { ReactElement, ReactNode } from 'react'

export type AppTab =
  | 'overview'
  | 'projects'
  | 'understand'
  | 'improve'
  | 'verify'
  | 'launch'
  | 'settings'

interface ShellProps {
  readonly activeTab: AppTab
  readonly onSelectTab: (tab: AppTab) => void
  readonly providerConnected?: boolean
  readonly projectName?: string
  readonly children: ReactNode
}

const TABS: ReadonlyArray<{ readonly id: AppTab; readonly label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'projects', label: 'My Projects' },
  { id: 'understand', label: 'Understand' },
  { id: 'improve', label: 'Improve' },
  { id: 'verify', label: 'Verify' },
  { id: 'launch', label: 'Launch' },
  { id: 'settings', label: 'Settings & Connections' },
]

/**
 * Ownward Application Shell.
 *
 * Implements the software ownership navigation architecture:
 * Overview | My Projects | Understand | Improve | Verify | Launch | Settings & Connections
 *
 * Uses brand colors: Obsidian (#141613), Momentum (#C5F477), Canvas (#F5F5EF), Sage (#819184).
 */
export function Shell({
  activeTab,
  onSelectTab,
  providerConnected = false,
  projectName,
  children,
}: ShellProps): ReactElement {
  return (
    <div className="flex h-full flex-col bg-[#141613] text-[#F5F5EF]">
      {/* Title bar */}
      <header
        className="drag-region flex h-14 shrink-0 items-center justify-between border-b border-[#242821] px-5"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        <div
          className="no-drag flex items-center gap-5"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {/* Logo & Brand Wordmark */}
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#C5F477] shadow-sm">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="15"
                height="15"
                viewBox="0 0 100 100"
                fill="none"
                stroke="#141613"
                strokeWidth="11"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M 65 55 A 28 28 0 1 1 43 23" />
                <path d="M 52 69 L 82 19 M 62 19 H 82 V 39" />
              </svg>
            </div>
            <span
              className="text-base font-semibold tracking-tight text-[#F5F5EF]"
              style={{ fontFamily: 'Inter Display, Inter, sans-serif' }}
            >
              ownward.
            </span>
          </div>

          {/* Software Ownership Navigation Journey */}
          <nav className="flex items-center gap-1 rounded-xl bg-[#1A1D18] p-1 border border-[#242821]">
            {TABS.map((tab) => {
              const active = activeTab === tab.id
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onSelectTab(tab.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'bg-[#C5F477] text-[#141613] shadow-sm'
                      : 'text-[#A7ABA1] hover:text-[#F5F5EF] hover:bg-[#20231E]'
                  }`}
                >
                  {tab.label}
                </button>
              )
            })}
          </nav>
        </div>

        {/* Status Indicators */}
        <div
          className="no-drag flex items-center gap-2.5 text-xs"
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {projectName && (
            <span className="rounded-lg border border-[#2A2F27] bg-[#1A1D18] px-3 py-1 text-[#A7ABA1]">
              Active: <strong className="text-[#F5F5EF]">{projectName}</strong>
            </span>
          )}

          <button
            type="button"
            onClick={() => onSelectTab('settings')}
            className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
              providerConnected
                ? 'bg-[#C5F477]/15 text-[#C5F477] border border-[#C5F477]/30'
                : 'bg-[#2A2F27] text-[#A7ABA1] border border-[#3B4236] hover:text-[#F5F5EF]'
            }`}
          >
            {providerConnected ? 'AI Provider Ready' : 'Setup Provider'}
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 overflow-y-auto">{children}</main>
    </div>
  )
}
