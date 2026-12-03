import { useState, type ReactElement } from 'react'

interface GenuineTaskArtifact {
  readonly id: string
  readonly title: string
  readonly category: string
  readonly requestedImprovement: string
  readonly whatWasTested: string
  readonly baselineLackedFunctionality: boolean
  readonly referencePassed: boolean
  readonly existingIntact: boolean
  readonly whatHasNotBeenVerified: string
  readonly technicalDetails: {
    readonly nopReward: number
    readonly oracleReward: number
    readonly regressionPassed: number
    readonly regressionTotal: number
    readonly featurePassed: number
    readonly featureTotal: number
    readonly patchHash: string
    readonly testFile: string
    readonly durationSec: number
  }
}

const GENUINE_TASKS: readonly GenuineTaskArtifact[] = [
  {
    id: 'json-schema-unique-items',
    title: 'Support uniqueItems in from-json-schema conversion',
    category: 'JSON Schema Validation',
    requestedImprovement:
      'Enable fromJSONSchema to support uniqueItems: true on array definitions and translate it to strict unique-element validation.',
    whatWasTested:
      'Verified array schema parsing with uniqueItems: true against non-unique items, ensuring duplicate items are correctly flagged while valid unique sets pass.',
    baselineLackedFunctionality: true,
    referencePassed: true,
    existingIntact: true,
    whatHasNotBeenVerified:
      'Does not test nested complex objects inside arrays or dynamic cyclic JSON pointers. Actual user project files have NOT been modified.',
    technicalDetails: {
      nopReward: 0,
      oracleReward: 1,
      regressionPassed: 75,
      regressionTotal: 75,
      featurePassed: 8,
      featureTotal: 8,
      patchHash: 'ef94ae6592bd49f020a403201bab888732e7ae595ef3f7182d4c855dd5959e59',
      testFile: 'tests/from-json-schema-unique-items.test.ts',
      durationSec: 114,
    },
  },
  {
    id: 'string-password-strength-check',
    title: 'Password complexity & entropy validator',
    category: 'Security & Validation',
    requestedImprovement:
      'Provide configurable password entropy checks, character class requirements (uppercase, lowercase, numbers, symbols), and common-weakness detection.',
    whatWasTested:
      'Verified rejection of common passwords, boundary length handling, mixed character class evaluation, and correct error reporting on failed assertions.',
    baselineLackedFunctionality: true,
    referencePassed: true,
    existingIntact: true,
    whatHasNotBeenVerified:
      'Hardware token integration, bcrypt/argon2 hashing pipelines, and live authentication service endpoints. Isolated reference solution does not update your working copy.',
    technicalDetails: {
      nopReward: 0,
      oracleReward: 1,
      regressionPassed: 75,
      regressionTotal: 75,
      featurePassed: 8,
      featureTotal: 8,
      patchHash: '6d4ef817c1bf2049d50125fba0c945b1e779a0eb9473b603d6d538f5f64bbf01',
      testFile: 'tests/password.test.ts',
      durationSec: 82,
    },
  },
]

export function VerifyPage(): ReactElement {
  const [selectedTaskId, setSelectedTaskId] = useState<string>('json-schema-unique-items')
  const [techExpanded, setTechExpanded] = useState<boolean>(false)

  const activeTask = GENUINE_TASKS.find((t) => t.id === selectedTaskId) ?? GENUINE_TASKS[0]!

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-8">
      {/* Title */}
      <div className="flex flex-col gap-1">
        <div className="inline-flex items-center gap-2 self-start rounded-full border border-[#C5F477]/30 bg-[#C5F477]/10 px-3 py-1 text-xs font-semibold text-[#C5F477]">
          <span>Genuine Harbor Demonstration Artifacts (2/5 Accepted)</span>
        </div>
        <h1
          className="text-2xl font-semibold tracking-tight text-[#F5F5EF]"
          style={{ fontFamily: 'Inter Display, Inter, sans-serif' }}
        >
          Independent Verification Results
        </h1>
        <p className="text-sm text-[#A7ABA1]">
          Review rigorous, independently validated development tasks executed in isolated sandboxes.
        </p>
      </div>

      {/* Critical Non-Equivalence Notice */}
      <div className="flex items-start gap-3 rounded-2xl border border-[#F59E0B]/30 bg-[#F59E0B]/10 p-4 text-xs text-[#FDE68A]">
        <span className="font-bold text-sm">⚠</span>
        <div className="flex flex-col gap-1 leading-relaxed">
          <strong className="text-[#F5F5EF]">Independent Reference Solution vs. Your Project State:</strong>
          <span>
            A passing isolated reference solution in Harbor proves that the improvement is mathematically possible
            and passes all regression tests. <strong>It does not mean your project repository has been updated.</strong>
            No changes have been applied to your working files.
          </span>
        </div>
      </div>

      {/* Task Selector Tabs */}
      <div className="flex gap-2 border-b border-[#242821] pb-3">
        {GENUINE_TASKS.map((task) => {
          const isSelected = activeTask.id === task.id
          return (
            <button
              key={task.id}
              type="button"
              onClick={() => setSelectedTaskId(task.id)}
              className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition ${
                isSelected
                  ? 'bg-[#C5F477] text-[#141613]'
                  : 'bg-[#1A1D18] text-[#A7ABA1] border border-[#2A2F27] hover:border-[#3B4236] hover:text-[#F5F5EF]'
              }`}
            >
              <span className="h-2 w-2 rounded-full bg-[#141613]" />
              <span>{task.title}</span>
              <span className="rounded bg-[#141613]/20 px-1.5 py-0.5 text-[10px]">
                Reward: 1.0
              </span>
            </button>
          )
        })}
      </div>

      {/* Understandable Verification Narrative */}
      <section className="flex flex-col gap-5 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
        <div>
          <span className="text-[11px] font-semibold uppercase tracking-wider text-[#C5F477]">
            {activeTask.category}
          </span>
          <h2 className="text-lg font-semibold text-[#F5F5EF] mt-0.5">
            {activeTask.title}
          </h2>
        </div>

        {/* Narrative Grid */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-xs">
          {/* What was requested */}
          <div className="flex flex-col gap-1.5 rounded-xl border border-[#242821] bg-[#141613] p-4">
            <span className="font-semibold text-[#819184] uppercase text-[10px]">
              What Improvement Was Requested
            </span>
            <p className="text-[#F5F5EF] leading-relaxed">
              {activeTask.requestedImprovement}
            </p>
          </div>

          {/* What was tested */}
          <div className="flex flex-col gap-1.5 rounded-xl border border-[#242821] bg-[#141613] p-4">
            <span className="font-semibold text-[#819184] uppercase text-[10px]">
              What Was Tested In Sandbox
            </span>
            <p className="text-[#F5F5EF] leading-relaxed">
              {activeTask.whatWasTested}
            </p>
          </div>
        </div>

        {/* Key Verification Checks */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex items-center gap-3 rounded-xl border border-[#2A2F27] bg-[#141613] p-3">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#C5F477]/15 text-[#C5F477] font-bold text-xs">
              ✓
            </span>
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-[#F5F5EF]">Baseline Lacked Feature</span>
              <span className="text-[10px] text-[#819184]">Nop reward = 0 (clean test failure)</span>
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-[#2A2F27] bg-[#141613] p-3">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#C5F477]/15 text-[#C5F477] font-bold text-xs">
              ✓
            </span>
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-[#F5F5EF]">Reference Solved Feature</span>
              <span className="text-[10px] text-[#819184]">Oracle reward = 1.0 (all 8 tests pass)</span>
            </div>
          </div>

          <div className="flex items-center gap-3 rounded-xl border border-[#2A2F27] bg-[#141613] p-3">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#C5F477]/15 text-[#C5F477] font-bold text-xs">
              ✓
            </span>
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-[#F5F5EF]">Existing Behavior Intact</span>
              <span className="text-[10px] text-[#819184]">75/75 regressions passed</span>
            </div>
          </div>
        </div>

        {/* What has NOT been verified */}
        <div className="flex flex-col gap-1.5 rounded-xl border border-[#2A2F27] bg-[#141613] p-4 text-xs">
          <span className="font-semibold text-[#F59E0B] uppercase text-[10px]">
            What Has Not Been Verified (Limits)
          </span>
          <p className="text-[#A7ABA1] leading-relaxed">
            {activeTask.whatHasNotBeenVerified}
          </p>
        </div>
      </section>

      {/* Expandable Technical Details */}
      <section className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5 shadow-sm">
        <button
          type="button"
          onClick={() => setTechExpanded(!techExpanded)}
          className="flex w-full items-center justify-between text-xs font-semibold text-[#A7ABA1] hover:text-[#F5F5EF]"
        >
          <span>Audit Evidence (Harbor Nop/Oracle, Test Counts, Patch Hash)</span>
          <span>{techExpanded ? '▲ Hide' : '▼ Expand'}</span>
        </button>

        {techExpanded && (
          <div className="mt-4 grid grid-cols-2 gap-3 pt-3 border-t border-[#242821] text-xs sm:grid-cols-4">
            <div className="rounded-xl bg-[#141613] p-3 border border-[#242821]">
              <span className="text-[#819184] text-[10px] block uppercase">Nop Reward</span>
              <span className="text-[#F5F5EF] font-mono font-semibold text-sm mt-0.5 block">
                {activeTask.technicalDetails.nopReward.toFixed(1)}
              </span>
            </div>
            <div className="rounded-xl bg-[#141613] p-3 border border-[#242821]">
              <span className="text-[#819184] text-[10px] block uppercase">Oracle Reward</span>
              <span className="text-[#C5F477] font-mono font-semibold text-sm mt-0.5 block">
                {activeTask.technicalDetails.oracleReward.toFixed(1)}
              </span>
            </div>
            <div className="rounded-xl bg-[#141613] p-3 border border-[#242821]">
              <span className="text-[#819184] text-[10px] block uppercase">Regression Suite</span>
              <span className="text-[#F5F5EF] font-mono font-semibold text-sm mt-0.5 block">
                {activeTask.technicalDetails.regressionPassed}/{activeTask.technicalDetails.regressionTotal}
              </span>
            </div>
            <div className="rounded-xl bg-[#141613] p-3 border border-[#242821]">
              <span className="text-[#819184] text-[10px] block uppercase">Execution Time</span>
              <span className="text-[#F5F5EF] font-mono font-semibold text-sm mt-0.5 block">
                {activeTask.technicalDetails.durationSec}s
              </span>
            </div>
            <div className="col-span-2 sm:col-span-4 rounded-xl bg-[#141613] p-3 border border-[#242821]">
              <span className="text-[#819184] text-[10px] block uppercase mb-1">
                Solution Patch SHA256 Hash
              </span>
              <span className="font-mono text-[11px] text-[#A7ABA1] break-all">
                {activeTask.technicalDetails.patchHash}
              </span>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
