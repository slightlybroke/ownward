import { useEffect, useState, type ReactElement } from 'react'
import type { ProjectAssessmentReport, RecentProjectRecord } from '../../../../shared/ipc/bridge'
import { VoiceBriefCapture } from '../../components/voice/VoiceBriefCapture'

interface OnboardingPageProps {
  readonly onAssessmentComplete: (report: ProjectAssessmentReport) => void
  readonly onOpenSettings: () => void
}

export function OnboardingPage({
  onAssessmentComplete,
  onOpenSettings,
}: OnboardingPageProps): ReactElement {
  const [projectPath, setProjectPath] = useState('')
  const [confirmedProjectName, setConfirmedProjectName] = useState<string | null>(null)
  const [voiceTranscript, setVoiceTranscript] = useState('')
  const [recentProjects, setRecentProjects] = useState<readonly RecentProjectRecord[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isDragging, setIsDragging] = useState(false)

  useEffect(() => {
    void window.ownward?.projects
      .getRecent()
      .then(setRecentProjects)
      .catch(() => undefined)
  }, [])

  function updateSelectedPath(p: string): void {
    setProjectPath(p)
    const base = p.replace(/[\\/]+$/, '').split(/[\\/]/).pop()
    setConfirmedProjectName(base ?? 'Selected Project')
  }

  async function handlePickDirectory(): Promise<void> {
    if (!window.ownward) return
    setError(null)
    const selected = await window.ownward.projects.pickDirectory()
    if (selected) {
      updateSelectedPath(selected)
    }
  }

  function handleDrop(e: React.DragEvent<HTMLDivElement>): void {
    e.preventDefault()
    setIsDragging(false)
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const first = e.dataTransfer.files[0]
      if (first && 'path' in first && typeof first.path === 'string') {
        updateSelectedPath(first.path)
      }
    }
  }

  async function handleAssessProject(): Promise<void> {
    if (!window.ownward) return
    if (!projectPath.trim()) {
      setError('Select or drop a local project folder first.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const report = await window.ownward.projects.inspect({
        projectPath: projectPath.trim(),
        ...(voiceTranscript.trim() ? { voiceTranscript: voiceTranscript.trim() } : {}),
      })
      // Save to recent projects
      await window.ownward.projects.saveRecent({
        path: report.projectPath,
        name: report.projectName,
      }).catch(() => undefined)

      onAssessmentComplete(report)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-8">
      {/* Product Hero */}
      <div className="flex flex-col gap-1.5">
        <div className="inline-flex items-center gap-2 self-start rounded-full border border-[#C5F477]/30 bg-[#C5F477]/10 px-3 py-1 text-xs font-semibold text-[#C5F477]">
          <span>Voice-First Software Ownership</span>
        </div>
        <h1
          className="text-2xl font-semibold tracking-tight text-[#F5F5EF]"
          style={{ fontFamily: 'Inter Display, Inter, sans-serif' }}
        >
          Bring Your Project to Ownward
        </h1>
        <p className="text-sm text-[#A7ABA1]">
          Ownward helps you understand what your software actually does, verify critical behaviors,
          and discover necessary improvements — in plain human language.
        </p>
      </div>

      {/* Step 1: Project Selection (Drag & Drop + Native Dialog) */}
      <section className="flex flex-col gap-3.5 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[#F5F5EF]">
              1. Choose Your Existing Project
            </h2>
            <p className="text-xs text-[#819184]">
              Select a project from your computer. Ownward inspects code locally without uploading source files.
            </p>
          </div>
          <span className="rounded-lg bg-[#141613] px-2.5 py-1 text-xs text-[#A7ABA1] border border-[#242821]">
            Native Local Access
          </span>
        </div>

        {/* Drag and Drop Zone */}
        <div
          onDragOver={(e) => {
            e.preventDefault()
            setIsDragging(true)
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-6 text-center transition ${
            isDragging
              ? 'border-[#C5F477] bg-[#C5F477]/10'
              : 'border-[#2A2F27] bg-[#141613]/60 hover:border-[#3B4236]'
          }`}
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#20231E] text-[#C5F477]">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
          </div>
          <div className="text-xs font-medium text-[#F5F5EF]">
            Drag and drop your project directory here, or browse below
          </div>
          <p className="text-[11px] text-[#819184]">
            Node.js, TypeScript, Python, or standard repository layouts supported
          </p>
        </div>

        {/* Path Input & Browse Button */}
        <div className="flex gap-2">
          <input
            type="text"
            value={projectPath}
            onChange={(e) => updateSelectedPath(e.target.value)}
            placeholder="D:\Projects\my-awesome-app"
            aria-label="Local project directory path"
            className="flex-1 rounded-xl border border-[#2A2F27] bg-[#141613] px-3.5 py-2.5 text-xs text-[#F5F5EF] placeholder:text-[#555E56] focus:border-[#C5F477] focus:outline-none"
          />
          <button
            type="button"
            onClick={handlePickDirectory}
            className="rounded-xl border border-[#3B4236] bg-[#242821] px-5 py-2.5 text-xs font-semibold text-[#F5F5EF] transition hover:border-[#C5F477] shadow-sm"
          >
            Browse Folder…
          </button>
        </div>

        {/* Immediate confirmation banner */}
        {confirmedProjectName && (
          <div className="flex items-center justify-between rounded-xl border border-[#C5F477]/30 bg-[#C5F477]/10 px-4 py-2.5 text-xs text-[#C5F477]">
            <div className="flex items-center gap-2">
              <span className="font-semibold">Selected Project:</span>
              <span className="text-[#F5F5EF]">{confirmedProjectName}</span>
              <span className="text-[11px] text-[#A7ABA1]">({projectPath})</span>
            </div>
            <span className="text-[10px] font-medium tracking-wide uppercase text-[#819184]">
              Ready to Inspect
            </span>
          </div>
        )}

        {/* Recent projects list if available */}
        {recentProjects.length > 0 && (
          <div className="mt-2 flex flex-col gap-1.5">
            <span className="text-[11px] font-semibold text-[#819184]">Recent Projects</span>
            <div className="flex flex-wrap gap-2">
              {recentProjects.map((p) => (
                <button
                  key={p.path}
                  type="button"
                  onClick={() => updateSelectedPath(p.path)}
                  className="flex items-center gap-2 rounded-lg border border-[#2A2F27] bg-[#141613] px-3 py-1.5 text-xs text-[#A7ABA1] transition hover:border-[#C5F477] hover:text-[#F5F5EF]"
                >
                  <span className="font-medium text-[#F5F5EF]">{p.name}</span>
                  <span className="text-[10px] text-[#819184] max-w-[200px] truncate">{p.path}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Clear privacy and data-sharing explanation */}
        <div className="flex items-start gap-2 rounded-xl bg-[#141613] p-3 text-[11px] text-[#819184] border border-[#242821]">
          <span className="text-[#C5F477] font-bold">✓</span>
          <span>
            <strong className="text-[#A7ABA1]">Local Privacy First:</strong> Your source files remain on your disk.
            Deterministic structural scans run 100% offline. No code or credentials are transmitted without explicit authorization.
          </span>
        </div>
      </section>

      {/* Step 2: Voice-First Project Story */}
      <VoiceBriefCapture value={voiceTranscript} onChange={setVoiceTranscript} />

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 px-4 py-3 text-xs text-[#FCA5A5]"
        >
          {error}
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center justify-between pt-2">
        <button
          type="button"
          onClick={onOpenSettings}
          className="text-xs text-[#819184] hover:text-[#F5F5EF] transition underline-offset-4 hover:underline"
        >
          Advanced Settings & Connections →
        </button>

        <button
          type="button"
          disabled={busy || !projectPath.trim()}
          onClick={handleAssessProject}
          className="rounded-xl bg-[#C5F477] px-6 py-3 text-sm font-semibold text-[#141613] transition hover:opacity-90 disabled:opacity-40 shadow-sm"
        >
          {busy ? 'Inspecting Project Locally…' : 'Inspect & Understand Project →'}
        </button>
      </div>
    </div>
  )
}
