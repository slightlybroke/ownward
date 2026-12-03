import { useState, type ReactElement } from 'react'
import type { BillingTierDeclaration, IntelligenceMode } from '@ownward/core'
import type { RendererProviderSummary } from '../../../../shared/ipc/bridge'

interface SettingsConnectionsPageProps {
  readonly providerSummary: RendererProviderSummary | null
  readonly onProviderUpdated: (summary: RendererProviderSummary) => void
}

export function SettingsConnectionsPage({
  providerSummary,
  onProviderUpdated,
}: SettingsConnectionsPageProps): ReactElement {
  const [apiKey, setApiKey] = useState('')
  const [billingTier, setBillingTier] = useState<BillingTierDeclaration>(
    providerSummary?.credential.billingTier ?? 'free',
  )
  const [mode, setMode] = useState<IntelligenceMode>(providerSummary?.mode ?? 'balanced')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Simulation test for recovery error states
  const [simulatedErrorState, setSimulatedErrorState] = useState<'overload' | 'quota' | null>(null)

  async function handleSaveProvider(): Promise<void> {
    if (!window.ownward) return
    setBusy(true)
    setError(null)
    setMsg(null)
    try {
      if (apiKey.trim().length > 0) {
        await window.ownward.providers.connectCredential({
          providerId: 'gemini',
          apiKey: apiKey.trim(),
          billingTier,
        })
        setApiKey('')
      } else {
        await window.ownward.providers.setBillingTier({
          providerId: 'gemini',
          billingTier,
        })
      }
      const nextSummary = await window.ownward.providers.setIntelligenceMode(mode)
      onProviderUpdated(nextSummary)
      const check = await window.ownward.providers.testConnection('gemini')
      setMsg(
        check.ok
          ? `Connected securely via ${nextSummary.credential.storageBackend} (${billingTier} tier).`
          : check.message,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-8 py-8">
      {/* Title */}
      <div className="flex flex-col gap-1">
        <h1
          className="text-2xl font-semibold tracking-tight text-[#F5F5EF]"
          style={{ fontFamily: 'Inter Display, Inter, sans-serif' }}
        >
          Settings & Connections
        </h1>
        <p className="text-sm text-[#A7ABA1]">
          Manage your AI provider credentials, model selection, privacy tier, and recovery options.
        </p>
      </div>

      {/* Safety Notice */}
      <div className="flex items-center justify-between rounded-xl border border-[#2A2F27] bg-[#1A1D18] p-4 text-xs">
        <div className="flex items-center gap-2 text-[#A7ABA1]">
          <span className="font-semibold text-[#F5F5EF]">Credential Security:</span>
          <span>Stored in OS-level encrypted storage (Windows DPAPI / Keychain). Never committed to code.</span>
        </div>
        <span className="rounded-lg bg-[#141613] px-2.5 py-1 text-[11px] font-semibold text-[#C5F477] border border-[#242821]">
          {providerSummary?.credential.configured ? 'Key Configured' : 'No Key'}
        </span>
      </div>

      {/* Provider Configuration */}
      <section className="flex flex-col gap-4 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
        <h2 className="text-sm font-semibold text-[#F5F5EF]">
          AI Intelligence Provider (Gemini API)
        </h2>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="sm:col-span-1">
            <label className="text-[11px] text-[#819184] block mb-1">API Key (BYOK)</label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                providerSummary?.credential.configured
                  ? 'Configured (enter new key to replace)'
                  : 'AIza...'
              }
              className="w-full rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF] placeholder:text-[#555E56] focus:border-[#C5F477] focus:outline-none"
            />
          </div>

          <div>
            <label className="text-[11px] text-[#819184] block mb-1">Billing Tier</label>
            <select
              value={billingTier}
              onChange={(e) => setBillingTier(e.target.value as BillingTierDeclaration)}
              className="w-full rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF] focus:border-[#C5F477] focus:outline-none"
            >
              <option value="free">Free Tier ($0/mo)</option>
              <option value="paid">Paid Tier (Pay-as-you-go)</option>
              <option value="unknown">Unknown</option>
            </select>
          </div>

          <div>
            <label className="text-[11px] text-[#819184] block mb-1">Intelligence Mode</label>
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value as IntelligenceMode)}
              className="w-full rounded-xl border border-[#2A2F27] bg-[#141613] px-3 py-2 text-xs text-[#F5F5EF] focus:border-[#C5F477] focus:outline-none"
            >
              <option value="quick">Quick (Fast, low token usage)</option>
              <option value="balanced">Balanced (Recommended)</option>
              <option value="thorough">Thorough (Multi-angle check)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <p className="max-w-xl text-[11px] text-[#819184]">
            {providerSummary?.privacyNotice.summary ??
              'Free Tier allows Google to use inputs to improve products; Paid Tier guarantees privacy.'}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={handleSaveProvider}
            className="rounded-xl border border-[#3B4236] bg-[#242821] px-5 py-2 text-xs font-semibold text-[#F5F5EF] transition hover:border-[#C5F477] disabled:opacity-50"
          >
            {busy ? 'Saving…' : 'Save & Test Connection'}
          </button>
        </div>

        {msg && <p className="text-xs text-[#C5F477] mt-1">{msg}</p>}
        {error && <p className="text-xs text-[#EF4444] mt-1">{error}</p>}
      </section>

      {/* Recovery & Error Handling Experience (Section 9) */}
      <section className="flex flex-col gap-4 rounded-2xl border border-[#2A2F27] bg-[#1A1D18] p-6 shadow-sm">
        <div>
          <h2 className="text-sm font-semibold text-[#F5F5EF]">
            Recovery & Error Resilience
          </h2>
          <p className="text-xs text-[#819184] mt-0.5">
            Understand how Ownward responds truthfully when external provider limits or overloads occur.
          </p>
        </div>

        {/* Understandable Error Explanations */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* Overload handling */}
          <div className="flex flex-col gap-2 rounded-xl border border-[#242821] bg-[#141613] p-4 text-xs">
            <span className="font-semibold text-[#FCD34D] uppercase text-[10px]">
              When Provider Overloads (503 / 429)
            </span>
            <p className="text-[#A7ABA1] leading-relaxed">
              &ldquo;Your AI provider is busy right now. Ownward has saved your progress. You can resume when the service becomes available.&rdquo;
            </p>
            <p className="text-[11px] text-[#819184]">
              Ownward records the checkpoint to disk and does not promise automatic recovery unless network capabilities allow.
            </p>
          </div>

          {/* Quota Exhaustion handling */}
          <div className="flex flex-col gap-2 rounded-xl border border-[#242821] bg-[#141613] p-4 text-xs">
            <span className="font-semibold text-[#FCA5A5] uppercase text-[10px]">
              When Quota Is Exhausted
            </span>
            <p className="text-[#A7ABA1] leading-relaxed">
              Execution pauses immediately. The campaign ledger saves remaining requests and budget. You can resume with an extended quota or upgrade to paid tier.
            </p>
            <p className="text-[11px] text-[#819184]">
              Zero inference requests are consumed automatically during error states.
            </p>
          </div>
        </div>

        {/* Interactive Error State Preview (for testing & verification) */}
        <div className="mt-2 flex flex-col gap-2 pt-3 border-t border-[#242821]">
          <span className="text-[11px] text-[#819184] font-semibold">Test Error State Message Display:</span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setSimulatedErrorState(simulatedErrorState === 'overload' ? null : 'overload')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                simulatedErrorState === 'overload'
                  ? 'bg-[#F59E0B] text-[#141613]'
                  : 'bg-[#141613] text-[#A7ABA1] border border-[#2A2F27]'
              }`}
            >
              Simulate Provider Overload
            </button>
            <button
              type="button"
              onClick={() => setSimulatedErrorState(simulatedErrorState === 'quota' ? null : 'quota')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                simulatedErrorState === 'quota'
                  ? 'bg-[#EF4444] text-[#141613]'
                  : 'bg-[#141613] text-[#A7ABA1] border border-[#2A2F27]'
              }`}
            >
              Simulate Quota Limit
            </button>
          </div>

          {simulatedErrorState === 'overload' && (
            <div className="mt-2 rounded-xl border border-[#F59E0B]/40 bg-[#F59E0B]/10 p-3.5 text-xs text-[#FDE68A]">
              <strong className="block font-semibold mb-1 text-[#F5F5EF]">Provider Overloaded</strong>
              Your AI provider is busy right now. Ownward has saved your progress. You can resume when the service becomes available.
            </div>
          )}

          {simulatedErrorState === 'quota' && (
            <div className="mt-2 rounded-xl border border-[#EF4444]/40 bg-[#EF4444]/10 p-3.5 text-xs text-[#FCA5A5]">
              <strong className="block font-semibold mb-1 text-[#F5F5EF]">Quota Ceiling Reached</strong>
              Campaign budget limit reached (121/140 consumed). Checkpoint preserved. Extend authorization in settings to continue.
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
