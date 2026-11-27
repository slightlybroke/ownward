import type { ReactElement } from 'react'

/**
 * Onboarding page â€” initial state presented to a first-time user.
 *
 * Communicates Ownward's value proposition and directs the user to
 * connect an intelligence provider and open their first project.
 */
export function OnboardingPage(): ReactElement {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-8 px-8">
      {/* Hero */}
      <div className="flex flex-col items-center gap-4 text-center">
        <div
          className="flex h-16 w-16 items-center justify-center rounded-[22px] bg-[#C5F477]"
          aria-hidden="true"
        >
          {/* Ownward icon â€” inline SVG from brand kit */}
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="36"
            height="36"
            viewBox="0 0 100 100"
            fill="none"
            stroke="#141613"
            strokeWidth="8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M 65 55 A 28 28 0 1 1 43 23" />
            <path d="M 52 69 L 82 19 M 62 19 H 82 V 39" />
          </svg>
        </div>

        <div className="flex flex-col items-center gap-1">
          <h1
            className="text-3xl font-semibold tracking-tight text-[#F5F5EF]"
            style={{ fontFamily: 'Inter Display, Inter, sans-serif' }}
          >
            ownward.
          </h1>
          <p className="text-sm text-[#819184]">Build it. Trust it. Own it.</p>
        </div>
      </div>

      {/* Value statement */}
      <div className="max-w-sm text-center">
        <p className="text-sm leading-relaxed text-[#A7ABA1]">
          Your voice-first technical partner. Understand, verify and confidently own the software
          you&apos;re building â€” without becoming a software engineer.
        </p>
      </div>

      {/* Primary action */}
      <button
        className="rounded-xl bg-[#C5F477] px-6 py-3 text-sm font-semibold text-[#141613] transition-opacity hover:opacity-90 active:opacity-80"
        onClick={() => {
          // Provider connection flow â€” implemented in next milestone
          console.warn('Provider connection: not yet implemented')
        }}
      >
        Get started
      </button>
    </div>
  )
}
