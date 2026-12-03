import { useState, type ReactElement } from 'react'
import type { ProjectAssessmentReport } from '../../../../shared/ipc/bridge'

interface UnderstandPageProps {
  readonly report: ProjectAssessmentReport | null
  readonly onGoToOnboarding: () => void
  readonly onGoToImprove: () => void
  readonly onGoToVerify: () => void
}

export function UnderstandPage({
  report,
  onGoToOnboarding,
  onGoToImprove,
  onGoToVerify: _onGoToVerify,
}: UnderstandPageProps): ReactElement {
  const [techDetailsExpanded, setTechDetailsExpanded] = useState(false)

  if (!report) {
    return (
      <div className="mx-auto flex max-w-xl flex-1 flex-col items-center justify-center gap-4 px-8 py-20 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#1A1D18] text-[#C5F477] border border-[#2A2F27]">
          <svg
            xmlns="http://www.w3.org/2000/svg"
            width="24"
            height="24"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-[#F5F5EF]">No Project Loaded Yet</h2>
        <p className="text-sm text-[#A7ABA1]">
          Bring an existing project folder in the Welcome tab to understand what your software does,
          review your intent, and see verified facts.
        </p>
        <button
          type="button"
          onClick={onGoToOnboarding}
          className="rounded-xl bg-[#C5F477] px-5 py-2.5 text-xs font-semibold text-[#141613] shadow-sm hover:opacity-90"
        >
          Select Project & Brief →
        </button>
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="flex h-2 w-2 rounded-full bg-[#C5F477]" />
            <h1 className="text-2xl font-semibold tracking-tight text-[#F5F5EF]">
              {report.projectName}
            </h1>
          </div>
          <p className="text-xs text-[#819184]">{report.projectPath}</p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onGoToImprove}
            className="rounded-xl bg-[#C5F477] px-4 py-2 text-xs font-semibold text-[#141613] transition hover:opacity-90 shadow-sm"
          >
            Plan Improvements →
          </button>
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Language / Stack</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">{report.language}</div>
        </div>
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Automated Test Runner</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">
            {report.testRunner ?? 'None detected'}
          </div>
        </div>
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Source Files (Scanned)</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">{report.sourceFileCount}</div>
        </div>
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Automated Test Files</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">{report.testFileCount}</div>
        </div>
      </div>

      {/* Section 1: User-Stated Intent (Voice Story) */}
      <section className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="rounded-md bg-[#C5F477]/15 px-2 py-0.5 text-[10px] font-semibold text-[#C5F477]">
              User-Stated Intent
            </span>
            <h2 className="text-sm font-semibold text-[#F5F5EF]">
              Your Project Vision & Constraints
            </h2>
          </div>
          {report.voiceBrief?.recordedAt && (
            <span className="text-[11px] text-[#819184]">
              Recorded {new Date(report.voiceBrief.recordedAt).toLocaleTimeString()}
            </span>
          )}
        </div>
        {report.voiceBrief?.transcript ? (
          <p className="mt-3 whitespace-pre-wrap rounded-xl border border-[#242821] bg-[#141613] p-4 text-xs leading-relaxed text-[#F5F5EF]">
            “{report.voiceBrief.transcript}”
          </p>
        ) : (
          <p className="mt-3 text-xs italic text-[#819184]">
            No voice brief or stated vision provided yet. You can add one anytime in Onboarding.
          </p>
        )}
      </section>

      {/* Section 2: Rigorous Epistemic Findings */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Verified Repository Facts */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F5F5EF]">Verified Repository Facts</h2>
            <span className="rounded-md bg-[#C5F477]/15 px-2 py-0.5 text-[10px] font-medium text-[#C5F477]">
              Deterministic
            </span>
          </div>
          <p className="text-xs text-[#819184]">
            Conclusively observed from local disk and Git commit tree:
          </p>
          <ul className="flex flex-col gap-2.5 text-xs text-[#A7ABA1]">
            {report.verifiedAreas.length > 0 ? (
              report.verifiedAreas.map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#C5F477]" />
                  <span className="text-[#F5F5EF]">{item}</span>
                </li>
              ))
            ) : (
              <li className="text-[#819184]">No automated verifications confirmed yet.</li>
            )}
          </ul>
        </section>

        {/* Unknown & Unverified Functionality */}
        <section className="flex flex-col gap-3 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F5F5EF]">
              Unknown & Unverified Areas
            </h2>
            <span className="rounded-md bg-[#F59E0B]/15 px-2 py-0.5 text-[10px] font-medium text-[#FCD34D]">
              Requires Test Run
            </span>
          </div>
          <p className="text-xs text-[#819184]">
            Not yet verified by an executed test suite or independent benchmark:
          </p>
          <ul className="flex flex-col gap-2.5 text-xs text-[#A7ABA1]">
            {report.unverifiedOrMissing.length > 0 ? (
              report.unverifiedOrMissing.map((item) => (
                <li key={item} className="flex items-start gap-2.5">
                  <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-[#F59E0B]" />
                  <span className="text-[#F5F5EF]">{item}</span>
                </li>
              ))
            ) : (
              <li className="text-[#819184]">All primary baseline areas have verification evidence.</li>
            )}
          </ul>
        </section>
      </div>

      {/* Epistemic Transparency Notice */}
      <div className="rounded-xl border border-[#242821] bg-[#141613] p-4 text-xs text-[#819184]">
        <div className="flex items-center gap-2 font-medium text-[#A7ABA1]">
          <span>Truthfulness & Epistemic Boundaries:</span>
        </div>
        <p className="mt-1 leading-relaxed">
          Ownward does not claim code works merely because source files or tests exist on disk.
          True verification requires executing code against independently verified reference solutions
          and regression benchmarks.
        </p>
      </div>

      {/* Expandable Technical Repository Details */}
      <section className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5 shadow-sm">
        <button
          type="button"
          onClick={() => setTechDetailsExpanded(!techDetailsExpanded)}
          className="flex w-full items-center justify-between text-xs font-semibold text-[#A7ABA1] hover:text-[#F5F5EF]"
        >
          <span>Technical Repository Details & Modules</span>
          <span>{techDetailsExpanded ? '▲ Hide' : '▼ Expand'}</span>
        </button>

        {techDetailsExpanded && (
          <div className="mt-4 flex flex-col gap-3 pt-3 border-t border-[#242821] text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[#819184]">Git Baseline Commit:</span>
              <span className="font-mono text-[#F5F5EF]">{report.actualCommit ?? 'Untracked'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#819184]">Package Manager:</span>
              <span className="text-[#F5F5EF]">{report.packageManager ?? 'None'}</span>
            </div>
            <div>
              <span className="text-[#819184]">Discovered Module Trees:</span>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {report.discoveredModules.map((m) => (
                  <span
                    key={m}
                    className="rounded-lg border border-[#2A2F27] bg-[#141613] px-2.5 py-1 font-mono text-[11px] text-[#A7ABA1]"
                  >
                    {m}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
