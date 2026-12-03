import { useEffect, useState, type ReactElement } from 'react'
import type {
  CampaignBudgetSnapshot,
  HarborDoctorSummary,
  TaskFactoryProgressPayload,
  TaskFactoryRunSummary,
  VerificationReportBundle,
} from '../../../../shared/ipc/bridge'

interface VerificationReportsPageProps {
  readonly defaultProjectPath?: string
  readonly defaultCommit?: string
  readonly defaultSourceRepo?: string
}

export function VerificationReportsPage({
  defaultProjectPath = '',
  defaultCommit = '',
  defaultSourceRepo = '',
}: VerificationReportsPageProps): ReactElement {
  const [outputDir, setOutputDir] = useState('.local/evaluation/generated/checkpoint-c-consolidated')
  const [bundle, setBundle] = useState<VerificationReportBundle | null>(null)
  const [doctor, setDoctor] = useState<HarborDoctorSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  // Task Factory execution state
  const [repoPath, setRepoPath] = useState(defaultProjectPath)
  const [baseCommit, setBaseCommit] = useState(defaultCommit)
  const [sourceRepo, setSourceRepo] = useState(defaultSourceRepo)
  const [runId, setRunId] = useState('desktop-run')
  const [taskCount, setTaskCount] = useState(1)
  const [maxRequests, setMaxRequests] = useState(8)
  const [model, setModel] = useState('gemini-3.5-flash-lite')
  const [resumeCheckpoint, setResumeCheckpoint] = useState(false)
  const [approved, setApproved] = useState(false)
  const [budget, setBudget] = useState<CampaignBudgetSnapshot | null>(null)
  const [running, setRunning] = useState(false)
  const [progressLog, setProgressLog] = useState<readonly TaskFactoryProgressPayload[]>([])
  const [runSummary, setRunSummary] = useState<TaskFactoryRunSummary | null>(null)

  useEffect(() => {
    void window.ownward?.harbor
      .doctor()
      .then(setDoctor)
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    if (!window.ownward?.taskFactory) return
    return window.ownward.taskFactory.onProgress((evt) => {
      setProgressLog((prev) => [...prev.slice(-19), evt])
    })
  }, [])

  async function refreshBudget(): Promise<void> {
    if (!window.ownward?.taskFactory || !repoPath.trim() || !baseCommit.trim()) return
    try {
      const next = await window.ownward.taskFactory.getBudgetStatus({
        repositoryPath: repoPath.trim(),
        baseCommit: baseCommit.trim(),
        outputDir: outputDir.trim(),
        runId: runId.trim() || 'desktop-run',
      })
      setBudget(next)
      if (next.checkpointExists) {
        setResumeCheckpoint(true)
      }
    } catch {
      // ignore if path not yet valid
    }
  }

  async function handlePickOutputDir(): Promise<void> {
    if (!window.ownward) return
    const dir = await window.ownward.projects.pickDirectory()
    if (dir) setOutputDir(dir)
  }

  async function handleLoadReports(targetDir = outputDir): Promise<void> {
    if (!window.ownward || !targetDir.trim()) return
    setLoading(true)
    setError(null)
    try {
      const next = await window.ownward.projects.loadVerificationReport(targetDir.trim())
      setBundle(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  async function handleStartRun(): Promise<void> {
    if (!window.ownward?.taskFactory) return
    if (!approved) {
      setError('Check the explicit approval box before starting Task Factory generation.')
      return
    }
    setRunning(true)
    setError(null)
    setProgressLog([])
    setRunSummary(null)
    try {
      const summary = await window.ownward.taskFactory.start({
        repositoryPath: repoPath.trim(),
        baseCommit: baseCommit.trim(),
        sourceRepo: sourceRepo.trim() || repoPath.trim(),
        outputDir: outputDir.trim(),
        runId: runId.trim() || 'desktop-run',
        taskCount,
        maxRequests,
        ...(model.trim().length > 0 ? { model: model.trim() } : {}),
        mode: 'balanced',
        resume: resumeCheckpoint,
        explicitlyApproved: true,
      })
      setRunSummary(summary)
      await refreshBudget()
      await handleLoadReports(outputDir)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRunning(false)
    }
  }

  async function handleCancelRun(): Promise<void> {
    if (!window.ownward?.taskFactory) return
    await window.ownward.taskFactory.cancel(runId.trim() || 'desktop-run')
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#F5F5EF]">
            Verification Reports
          </h1>
          <p className="text-sm text-[#A7ABA1]">
            Run Task Factory with explicit budget approval or inspect independent Harbor container
            validation evidence.
          </p>
        </div>

        <div className="rounded-xl border border-[#2A2F27] bg-[#1A1D18] px-3 py-2 text-xs text-[#A7ABA1]">
          {doctor
            ? `Harbor ${doctor.harborVersion ?? 'missing'} · Docker ${doctor.dockerAvailable ? (doctor.dockerServerVersion ?? 'ok') : 'unavailable'
            }`
            : 'Checking Harbor & Docker…'}
        </div>
      </div>

      {/* Engine Control Panel */}
      <section className="flex flex-col gap-3 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#F5F5EF]">
              Generate & Verify Tasks (Task Factory Engine)
            </h2>
            <p className="text-xs text-[#819184]">
              Uses your connected key and canonical campaign ledger with explicit approval and
              cancellation.
            </p>
          </div>
          <button
            type="button"
            onClick={refreshBudget}
            className="rounded-lg border border-[#3B4236] bg-[#242821] px-3 py-1 text-[11px] text-[#F5F5EF]"
          >
            Check Budget & Checkpoint
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <input
            type="text"
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
            placeholder="Repository path"
            className="rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF]"
          />
          <input
            type="text"
            value={baseCommit}
            onChange={(e) => setBaseCommit(e.target.value)}
            placeholder="Baseline commit SHA"
            className="rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF]"
          />
          <input
            type="text"
            value={sourceRepo}
            onChange={(e) => setSourceRepo(e.target.value)}
            placeholder="Source repo (e.g. colinhacks/zod)"
            className="rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <input
            type="text"
            value={runId}
            onChange={(e) => setRunId(e.target.value)}
            placeholder="Run ID"
            className="rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF]"
          />
          <input
            type="text"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder="Model"
            className="rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF]"
          />
          <input
            type="number"
            min={1}
            max={10}
            value={taskCount}
            onChange={(e) => setTaskCount(Number(e.target.value) || 1)}
            aria-label="Target task count"
            className="rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF]"
          />
          <input
            type="number"
            min={1}
            max={100}
            value={maxRequests}
            onChange={(e) => setMaxRequests(Number(e.target.value) || 1)}
            aria-label="Max requests"
            className="rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF]"
          />
        </div>

        {budget && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-[11px] text-[#A7ABA1]">
            <span>
              Ledger: {budget.requestsUsed}/{budget.authorizedCumulativeMaxRequests} requests used
            </span>
            <span>Remaining: {budget.remainingRequests}</span>
            <span>Est. usage: ${budget.estimatedCostUsd.toFixed(4)}</span>
            {budget.checkpointExists && (
              <span className="text-[#C5F477]">Saved checkpoint ready to resume</span>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1.5 text-xs text-[#A7ABA1]">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={resumeCheckpoint}
                onChange={(e) => setResumeCheckpoint(e.target.checked)}
              />
              <span>Resume from saved checkpoint if available</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={approved}
                onChange={(e) => setApproved(e.target.checked)}
              />
              <span>I explicitly approve running Task Factory within the request limit</span>
            </label>
          </div>

          <div className="flex gap-2">
            {running && (
              <button
                type="button"
                onClick={handleCancelRun}
                className="rounded-xl border border-[#EF4444]/50 bg-[#EF4444]/15 px-4 py-2 text-xs font-semibold text-[#FCA5A5]"
              >
                Cancel Run
              </button>
            )}
            <button
              type="button"
              disabled={running || !approved}
              onClick={handleStartRun}
              className="rounded-xl bg-[#C5F477] px-5 py-2 text-xs font-semibold text-[#141613] disabled:opacity-50"
            >
              {running ? 'Running Pipeline…' : 'Start Generation'}
            </button>
          </div>
        </div>

        {progressLog.length > 0 && (
          <div className="max-h-28 overflow-y-auto rounded-xl border border-[#2A2F27] bg-[#141613] p-3 text-[11px] text-[#A7ABA1]">
            {progressLog.map((evt, idx) => (
              <div key={`${evt.timestamp}-${idx}`}>
                <span className="text-[#C5F477]">[{evt.stage}]</span>{' '}
                {evt.taskSlug ? `(${evt.taskSlug}) ` : ''}
                {evt.message}
              </div>
            ))}
          </div>
        )}

        {runSummary && (
          <div className="rounded-xl border border-[#C5F477]/30 bg-[#C5F477]/10 px-3 py-2 text-xs text-[#F5F5EF]">
            Run {runSummary.runId} finished ({runSummary.status}): {runSummary.validatedCount}{' '}
            accepted, {runSummary.rejectedCount} rejected.
          </div>
        )}
      </section>

      {/* Load Existing Evidence */}
      <div className="flex gap-2">
        <input
          type="text"
          value={outputDir}
          onChange={(e) => setOutputDir(e.target.value)}
          placeholder="Path to Task Factory / Harbor output folder"
          className="flex-1 rounded-xl border border-[#2A2F27] bg-[#1A1D18] px-3 py-2 text-xs text-[#F5F5EF] focus:border-[#C5F477] focus:outline-none"
        />
        <button
          type="button"
          onClick={handlePickOutputDir}
          className="rounded-xl border border-[#3B4236] bg-[#242821] px-4 py-2 text-xs font-medium text-[#F5F5EF]"
        >
          Browse…
        </button>
        <button
          type="button"
          disabled={loading}
          onClick={() => handleLoadReports(outputDir)}
          className="rounded-xl bg-[#C5F477] px-5 py-2 text-xs font-semibold text-[#141613] disabled:opacity-50"
        >
          {loading ? 'Loading…' : 'Load Evidence'}
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#FCA5A5]">
          {error}
        </div>
      )}

      {bundle && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#A7ABA1]">
            <span className="rounded-lg bg-[#C5F477]/15 px-2.5 py-1 font-semibold text-[#C5F477]">
              Accepted: {bundle.acceptedCount}
            </span>
            <span className="rounded-lg bg-[#2A2F27] px-2.5 py-1 font-semibold text-[#F5F5EF]">
              Rejected / Pending: {bundle.rejectedCount}
            </span>
            {bundle.sourceRepo && <span>Repo: {bundle.sourceRepo}</span>}
            {bundle.baseCommit && <span>Baseline: {bundle.baseCommit.slice(0, 10)}</span>}
          </div>

          {bundle.tasks.length === 0 ? (
            <div className="rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5 text-xs text-[#A7ABA1]">
              No task packages found in this folder.
            </div>
          ) : (
            bundle.tasks.map((task) => (
              <article
                key={task.slug}
                className="flex flex-col gap-3 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-[#F5F5EF]">{task.title}</h2>
                    <span className="text-[11px] text-[#819184]">
                      {task.slug} · {task.category}
                    </span>
                  </div>
                  <span
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${task.validated
                      ? 'bg-[#C5F477]/15 text-[#C5F477]'
                      : 'bg-[#FCD34D]/15 text-[#FCD34D]'
                      }`}
                  >
                    {task.validated
                      ? 'Harbor Verified'
                      : (task.outcomeClassification ?? task.acceptanceStatus)}
                  </span>
                </div>

                <p className="text-xs text-[#A7ABA1]">{task.summary}</p>

                <div className="flex flex-wrap gap-3 text-[11px] text-[#A7ABA1]">
                  {task.nopReward !== undefined && (
                    <span>Baseline (nop) reward: {task.nopReward}</span>
                  )}
                  {task.oracleReward !== undefined && (
                    <span>Reference (oracle) reward: {task.oracleReward}</span>
                  )}
                  {task.regressionTotal !== undefined && (
                    <span>
                      Regression tests: {task.regressionPassed}/{task.regressionTotal}
                    </span>
                  )}
                  {task.featureTotal !== undefined && (
                    <span>
                      Feature tests: {task.featurePassed}/{task.featureTotal}
                    </span>
                  )}
                </div>

                {task.instructionPreview && (
                  <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[#2A2F27] bg-[#141613] p-3 text-[11px] text-[#A7ABA1]">
                    {task.instructionPreview}
                  </pre>
                )}
              </article>
            ))
          )}
        </div>
      )}
    </div>
  )
}
