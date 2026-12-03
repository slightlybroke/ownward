import type { ReactElement } from 'react'
import type { ProjectAssessmentReport } from '../../../../shared/ipc/bridge'

interface ProjectAssessmentPageProps {
  readonly report: ProjectAssessmentReport | null
  readonly onGoToOnboarding: () => void
  readonly onGoToReports: () => void
}

export function ProjectAssessmentPage({
  report,
  onGoToOnboarding,
  onGoToReports,
}: ProjectAssessmentPageProps): ReactElement {
  if (!report) {
    return (
      <div className="mx-auto flex max-w-xl flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
        <h2 className="text-lg font-semibold text-[#F5F5EF]">No Project Assessed Yet</h2>
        <p className="text-sm text-[#A7ABA1]">
          Select a local project directory and capture your voice brief in Onboarding to inspect
          what exists and what still needs verification.
        </p>
        <button
          type="button"
          onClick={onGoToOnboarding}
          className="rounded-xl bg-[#C5F477] px-5 py-2.5 text-xs font-semibold text-[#141613]"
        >
          Go to Onboarding
        </button>
      </div>
    )
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F5F5EF]">
            {report.projectName}
          </h1>
          <p className="text-xs text-[#819184]">{report.projectPath}</p>
        </div>
        <button
          type="button"
          onClick={onGoToReports}
          className="rounded-xl bg-[#C5F477] px-4 py-2 text-xs font-semibold text-[#141613]"
        >
          Open Verification Reports
        </button>
      </div>

      {/* Metrics */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Language</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">{report.language}</div>
        </div>
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Test Runner</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">
            {report.testRunner ?? 'Not detected'}
          </div>
        </div>
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Source Files</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">{report.sourceFileCount}</div>
        </div>
        <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-4">
          <div className="text-[11px] text-[#819184]">Test Files</div>
          <div className="mt-1 text-sm font-semibold text-[#F5F5EF]">{report.testFileCount}</div>
        </div>
      </div>

      {report.voiceBrief && (
        <section className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-[#C5F477]">
            Your Stated Intent (Voice Brief)
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-[#F5F5EF]">
            “{report.voiceBrief.transcript}”
          </p>
        </section>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5EF]">Verified Repository Facts</h2>
            <span className="rounded-md bg-[#C5F477]/15 px-2 py-0.5 text-[10px] font-medium text-[#C5F477]">
              Deterministic Scan
            </span>
          </div>
          <ul className="mt-3 flex flex-col gap-2 text-xs text-[#A7ABA1]">
            {report.verifiedAreas.length > 0 ? (
              report.verifiedAreas.map((item) => (
                <li key={item} className="flex items-start gap-2">
                  <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#C5F477]" />
                  <span>{item}</span>
                </li>
              ))
            ) : (
              <li>No baseline verification signals found yet.</li>
            )}
          </ul>
          {report.discoveredModules.length > 0 && (
            <div className="mt-4">
              <div className="text-[11px] font-medium text-[#819184]">Observed Modules</div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {report.discoveredModules.map((mod) => (
                  <span
                    key={mod}
                    className="rounded-lg border border-[#2A2F27] bg-[#141613] px-2 py-0.5 text-[11px] text-[#A7ABA1]"
                  >
                    {mod}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5EF]">
              Unverified & Unknown Information
            </h2>
            <span
              className={`rounded-lg px-2 py-0.5 text-[11px] font-medium ${
                report.deploymentReadiness.status === 'ready_for_review'
                  ? 'bg-[#C5F477]/15 text-[#C5F477]'
                  : 'bg-[#FCD34D]/15 text-[#FCD34D]'
              }`}
            >
              {report.deploymentReadiness.status === 'ready_for_review'
                ? 'Ready for Task Verification'
                : 'Needs Verification'}
            </span>
          </div>
          <p className="mt-2 text-xs text-[#A7ABA1]">{report.deploymentReadiness.summary}</p>
          <p className="mt-1 text-[11px] text-[#819184]">
            Runtime behavior, business logic correctness, and production secrets are not inferred
            until Harbor verification runs.
          </p>
          <ul className="mt-3 flex flex-col gap-2 text-xs text-[#A7ABA1]">
            {report.unverifiedOrMissing.map((item) => (
              <li key={item} className="flex items-start gap-2">
                <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#FCD34D]" />
                <span>{item}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
