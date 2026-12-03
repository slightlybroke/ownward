/**
 * @ownward/core/node — Node-only public API surface
 *
 * Exposes filesystem and OS-process utilities (cross-process campaign locks and
 * durable campaign ledgers) that rely on `node:*` built-ins and must not be
 * bundled into browser/Electron renderer targets.
 */
export {
  DurableCampaignLedger,
  acquireCampaignLock,
  deriveCampaignKey,
  isProcessAlive,
  resolveDefaultCampaignDir,
  type CampaignAgentAllowanceExtension,
  type CampaignAgentSessionRecord,
  type CampaignAgentSessionState,
  type CampaignAllowanceExtension,
  type CampaignLedgerState,
  type CampaignLockHandle,
  type CampaignLockRecord,
  type CampaignReservationRecord,
  type CampaignReservationState,
} from './intelligence/campaignLedger'
