import type { ReactElement } from 'react'
import type { ProjectAssessmentReport } from '../../../../shared/ipc/bridge'

interface OverviewPageProps {
  readonly report: ProjectAssessmentReport | null
  readonly onGoToProjects: () => void
  readonly onGoToUnderstand: () => void
  readonly onGoToImprove: () => void
  readonly onGoToVerify: () => void
  readonly onGoToLaunch: () => void
}

export function OverviewPage({
  report,
  onGoToProjects,
  onGoToUnderstand,
  onGoToImprove,
  onGoToVerify,
  onGoToLaunch,
}: OverviewPageProps): ReactElement {
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-8">
      {/* Hero */}
      <div className="flex flex-col gap-1.5">
        <div className="inline-flex items-center gap-2 self-start rounded-full border border-[#C5F477]/30 bg-[#C5F477]/10 px-3 py-1 text-xs font-semibold text-[#C5F477]">
          <span>Software Ownership Platform</span>
        </div>
        <h1
          className="text-3xl font-semibold tracking-tight text-[#F5F5EF]"
          style={{ fontFamily: 'Inter Display, Inter, sans-serif' }}
        >
          Welcome to Ownward
        </h1>
        <p className="text-sm text-[#A7ABA1] max-w-2xl leading-relaxed">
          The voice-first software ownership platform for builders who build with AI.
          Understand your code, identify what is missing or broken, discover improvements,
          and independently verify development outcomes.
        </p>
      </div>

      {/* Active Project Card */}
      {report ? (
        <section className="flex flex-col gap-4 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#819184]">
                Active Project
              </span>
              <h2 className="text-xl font-semibold text-[#F5F5EF] mt-0.5">{report.projectName}</h2>
              <p className="text-xs text-[#819184]">{report.projectPath}</p>
            </div>
            <button
              type="button"
              onClick={onGoToUnderstand}
              className="rounded-xl bg-[#C5F477] px-4 py-2 text-xs font-semibold text-[#141613] shadow-sm hover:opacity-90"
            >
              Explore In Understand →
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 pt-2 border-t border-[#242821] text-xs">
            <div>
              <span className="text-[#819184] text-[11px] block">Stack</span>
              <strong className="text-[#F5F5EF]">{report.language}</strong>
            </div>
            <div>
              <span className="text-[#819184] text-[11px] block">Test Harness</span>
              <strong className="text-[#F5F5EF]">{report.testRunner ?? 'None'}</strong>
            </div>
            <div>
              <span className="text-[#819184] text-[11px] block">Source Files</span>
              <strong className="text-[#F5F5EF]">{report.sourceFileCount} files</strong>
            </div>
            <div>
              <span className="text-[#819184] text-[11px] block">Readiness</span>
              <strong className="text-[#C5F477]">
                {report.deploymentReadiness.status === 'ready_for_review'
                  ? 'Ready for Review'
                  : 'Needs Verification'}
              </strong>
            </div>
          </div>
        </section>
      ) : (
        <section className="flex flex-col gap-4 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-[#F5F5EF]">Get Started with Your Project</h2>
              <p className="text-xs text-[#819184] mt-0.5">
                Bring an existing repository folder and explain your vision in your own voice.
              </p>
            </div>
            <button
              type="button"
              onClick={onGoToProjects}
              className="rounded-xl bg-[#C5F477] px-5 py-2.5 text-xs font-semibold text-[#141613] shadow-sm hover:opacity-90"
            >
              Select Project Folder →
            </button>
          </div>
        </section>
      )}

      {/* The 5 Pillars of Software Ownership */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <button
          type="button"
          onClick={onGoToUnderstand}
          className="flex flex-col items-start gap-2 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5 text-left transition hover:border-[#C5F477]/60 group"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#20231E] text-[#C5F477] group-hover:bg-[#C5F477] group-hover:text-[#141613] transition">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
          </div>
          <h3 className="text-sm font-semibold text-[#F5F5EF]">Understand</h3>
          <p className="text-xs text-[#819184] leading-relaxed">
            Translate complex repository structures into clear, verified findings and stated user intent.
          </p>
        </button>

        <button
          type="button"
          onClick={onGoToImprove}
          className="flex flex-col items-start gap-2 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5 text-left transition hover:border-[#C5F477]/60 group"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#20231E] text-[#C5F477] group-hover:bg-[#C5F477] group-hover:text-[#141613] transition">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
          </div>
          <h3 className="text-sm font-semibold text-[#F5F5EF]">Improve</h3>
          <p className="text-xs text-[#819184] leading-relaxed">
            A guided 6-step workflow that scopes, authorizes, and safely runs isolated task generation.
          </p>
        </button>

        <button
          type="button"
          onClick={onGoToVerify}
          className="flex flex-col items-start gap-2 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5 text-left transition hover:border-[#C5F477]/60 group"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#20231E] text-[#C5F477] group-hover:bg-[#C5F477] group-hover:text-[#141613] transition">
            <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
          </div>
          <h3 className="text-sm font-semibold text-[#F5F5EF]">Verify</h3>
          <p className="text-xs text-[#819184] leading-relaxed">
            Review genuine Harbor sandbox benchmarks, baseline absence, and reference solutions.
          </p>
        </button>

        <button
          type="button"
          onClick={onGoToLaunch}
          className="flex flex-col items-start gap-2 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5 text-left transition hover:border-[#C5F477]/60 group sm:col-span-2 lg:col-span-3"
        >
          <div className="flex items-center justify-between w-full">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#20231E] text-[#C5F477] group-hover:bg-[#C5F477] group-hover:text-[#141613] transition">
                <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/></svg>
              </div>
              <div className="flex flex-col">
                <h3 className="text-sm font-semibold text-[#F5F5EF]">Launch Readiness & Maintenance</h3>
                <p className="text-xs text-[#819184]">
                  Assess build configuration, test coverage, and export your Software Ownership Report.
                </p>
              </div>
            </div>
            <span className="text-xs font-semibold text-[#C5F477] group-hover:translate-x-1 transition">
              Review Readiness →
            </span>
          </div>
        </button>
      </div>
    </div>
  )
}
