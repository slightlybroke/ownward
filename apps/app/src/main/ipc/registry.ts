import { app, BrowserWindow, dialog, ipcMain, safeStorage } from 'electron'
import Store from 'electron-store'
import {
  redactSensitiveText,
  type BillingTierDeclaration,
  type IntelligenceMode,
} from '@ownward/core'
import {
  inspectLocalProject,
  loadVerificationReportBundle,
  runHarborDoctorSummary,
} from '../services/projectService'
import { DesktopTaskFactoryService } from '../services/taskFactoryService'
import {
  MainCredentialStore,
  type StoredCredentialRecord,
} from '../security/credentialStore'
import {
  ProviderSettingsService,
  type PersistedProviderSettings,
} from '../settings/providerSettings'

interface RecentProjectStored {
  path: string
  name: string
  lastOpenedAt: string
}

interface OwnwardElectronStoreSchema {
  credentials: Record<string, StoredCredentialRecord>
  providerSettings?: PersistedProviderSettings
  recentProjects?: RecentProjectStored[]
}

const VALID_PROVIDER_IDS = new Set(['gemini'])
const VALID_BILLING_TIERS = new Set<BillingTierDeclaration>(['unknown', 'free', 'paid'])
const VALID_MODES = new Set<IntelligenceMode>(['quick', 'balanced', 'thorough'])

function assertRecord(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid IPC payload for ${context}: expected object.`)
  }
  return value as Record<string, unknown>
}

function assertProviderId(value: unknown): string {
  if (typeof value !== 'string' || !VALID_PROVIDER_IDS.has(value)) {
    throw new Error('Invalid IPC providerId: expected supported provider identifier.')
  }
  return value
}

function assertOptionalProviderId(value: unknown): string {
  if (value === undefined) return 'gemini'
  return assertProviderId(value)
}

function assertBillingTier(value: unknown): BillingTierDeclaration {
  if (typeof value !== 'string' || !VALID_BILLING_TIERS.has(value as BillingTierDeclaration)) {
    throw new Error('Invalid IPC billingTier: expected unknown, free, or paid.')
  }
  return value as BillingTierDeclaration
}

function assertNonEmptyString(value: unknown, field: string, maxLength = 512): string {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > maxLength) {
    throw new Error(`Invalid IPC field "${field}": expected non-empty string.`)
  }
  return value.trim()
}

function withRedactedIpcErrors<TArgs extends unknown[], TResult>(
  fn: (...args: TArgs) => TResult | Promise<TResult>,
): (_event: unknown, ...args: TArgs) => Promise<TResult> {
  return async (_event, ...args) => {
    try {
      return await fn(...args)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw new Error(redactSensitiveText(msg))
    }
  }
}

let settingsService: ProviderSettingsService | undefined
let sharedCredentialStore: MainCredentialStore | undefined

export function getMainCredentialStore(): MainCredentialStore {
  if (sharedCredentialStore) return sharedCredentialStore

  const StoreCtor =
    (Store as unknown as { default?: typeof Store }).default ?? Store
  const store = new StoreCtor<OwnwardElectronStoreSchema>({
    name: 'ownward-settings',
    defaults: {
      credentials: {},
    },
  })

  sharedCredentialStore = new MainCredentialStore(safeStorage, {
    get: (providerId) => store.get('credentials')[providerId],
    set: (providerId, record) => {
      const existing = store.get('credentials')
      store.set('credentials', { ...existing, [providerId]: record })
    },
    delete: (providerId) => {
      const existing = { ...store.get('credentials') }
      delete existing[providerId]
      store.set('credentials', existing)
    },
  })
  return sharedCredentialStore
}

export function getMainProviderSettingsService(): ProviderSettingsService {
  if (settingsService) return settingsService

  const StoreCtor =
    (Store as unknown as { default?: typeof Store }).default ?? Store
  const store = new StoreCtor<OwnwardElectronStoreSchema>({
    name: 'ownward-settings',
    defaults: {
      credentials: {},
    },
  })

  const credentialStore = getMainCredentialStore()

  settingsService = new ProviderSettingsService(credentialStore, {
    get: () => store.get('providerSettings'),
    set: (next) => store.set('providerSettings', next),
  })

  return settingsService
}

export interface IpcHandleRegistrar {
  handle(
    channel: string,
    listener: (_event: unknown, ...args: unknown[]) => Promise<unknown>,
  ): void
}

export function registerValidatedProviderIpcHandlers(
  ipc: IpcHandleRegistrar,
  providers: ProviderSettingsService,
  getAppVersion: () => string,
): void {
  ipc.handle('app:getVersion', withRedactedIpcErrors(() => getAppVersion()))

  ipc.handle(
    'providers:getSummary',
    withRedactedIpcErrors((providerId?: unknown) =>
      providers.getSummary(assertOptionalProviderId(providerId)),
    ),
  )

  ipc.handle(
    'providers:connectCredential',
    withRedactedIpcErrors((rawParams: unknown) => {
      const obj = assertRecord(rawParams, 'providers:connectCredential')
      const providerId = assertProviderId(obj['providerId'])
      const apiKey = assertNonEmptyString(obj['apiKey'], 'apiKey', 1024)
      const billingTier =
        obj['billingTier'] !== undefined ? assertBillingTier(obj['billingTier']) : undefined
      return providers.connectCredential({
        providerId,
        apiKey,
        ...(billingTier !== undefined ? { billingTier } : {}),
      })
    }),
  )

  ipc.handle(
    'providers:setBillingTier',
    withRedactedIpcErrors((rawParams: unknown) => {
      const obj = assertRecord(rawParams, 'providers:setBillingTier')
      return providers.setBillingTier(
        assertProviderId(obj['providerId']),
        assertBillingTier(obj['billingTier']),
      )
    }),
  )

  ipc.handle(
    'providers:removeCredential',
    withRedactedIpcErrors((providerId: unknown) =>
      providers.removeCredential(assertProviderId(providerId)),
    ),
  )

  ipc.handle(
    'providers:testConnection',
    withRedactedIpcErrors((providerId?: unknown) =>
      providers.testConnection(assertOptionalProviderId(providerId)),
    ),
  )

  ipc.handle(
    'providers:discoverModels',
    withRedactedIpcErrors((rawParams?: unknown) => {
      if (rawParams === undefined) {
        return providers.discoverModels({ providerId: 'gemini' })
      }
      const obj = assertRecord(rawParams, 'providers:discoverModels')
      const providerId = assertOptionalProviderId(obj['providerId'])
      if (obj['refresh'] !== undefined && typeof obj['refresh'] !== 'boolean') {
        throw new Error('Invalid IPC field "refresh": expected boolean.')
      }
      return providers.discoverModels({
        providerId,
        ...(typeof obj['refresh'] === 'boolean' ? { refresh: obj['refresh'] } : {}),
      })
    }),
  )

  ipc.handle(
    'providers:setIntelligenceMode',
    withRedactedIpcErrors((mode: unknown) => {
      if (typeof mode !== 'string' || !VALID_MODES.has(mode as IntelligenceMode)) {
        throw new Error('Invalid IPC intelligence mode: expected quick, balanced, or thorough.')
      }
      return providers.setIntelligenceMode(mode as IntelligenceMode)
    }),
  )

  ipc.handle(
    'providers:selectModel',
    withRedactedIpcErrors((rawParams: unknown) => {
      const obj = assertRecord(rawParams, 'providers:selectModel')
      return providers.selectModel(
        assertProviderId(obj['providerId']),
        assertNonEmptyString(obj['modelId'], 'modelId', 200),
      )
    }),
  )

  ipc.handle(
    'providers:restoreRecommendedDefaults',
    withRedactedIpcErrors((providerId?: unknown) =>
      providers.restoreRecommendedDefaults(assertOptionalProviderId(providerId)),
    ),
  )

  ipc.handle(
    'providers:resolveModelForStage',
    withRedactedIpcErrors((rawParams?: unknown) => {
      if (rawParams === undefined) {
        return providers.resolveModelForStage({ providerId: 'gemini' })
      }
      const obj = assertRecord(rawParams, 'providers:resolveModelForStage')
      const providerId = assertOptionalProviderId(obj['providerId'])
      if (
        obj['refreshDiscovery'] !== undefined &&
        typeof obj['refreshDiscovery'] !== 'boolean'
      ) {
        throw new Error('Invalid IPC field "refreshDiscovery": expected boolean.')
      }
      return providers.resolveModelForStage({
        providerId,
        ...(typeof obj['refreshDiscovery'] === 'boolean'
          ? { refreshDiscovery: obj['refreshDiscovery'] }
          : {}),
      })
    }),
  )

  ipc.handle(
    'projects:pickDirectory',
    withRedactedIpcErrors(async () => {
      const res = await dialog.showOpenDialog({
        properties: ['openDirectory'],
        title: 'Select Project Repository',
      })
      if (res.canceled || res.filePaths.length === 0) {
        return null
      }
      return res.filePaths[0] ?? null
    }),
  )

  ipc.handle(
    'projects:inspect',
    withRedactedIpcErrors((rawParams: unknown) => {
      const obj = assertRecord(rawParams, 'projects:inspect')
      const projectPath = assertNonEmptyString(obj['projectPath'], 'projectPath', 1024)
      const voiceTranscript =
        typeof obj['voiceTranscript'] === 'string' && obj['voiceTranscript'].trim().length > 0
          ? obj['voiceTranscript'].trim().slice(0, 8000)
          : undefined
      return inspectLocalProject({
        projectPath,
        ...(voiceTranscript !== undefined ? { voiceTranscript } : {}),
      })
    }),
  )

  ipc.handle(
    'projects:loadVerificationReport',
    withRedactedIpcErrors((rawOutputDir: unknown) => {
      const outputDir = assertNonEmptyString(rawOutputDir, 'outputDir', 1024)
      return loadVerificationReportBundle(outputDir)
    }),
  )

  ipc.handle(
    'projects:getRecent',
    withRedactedIpcErrors(async () => {
      const StoreCtor =
        (Store as unknown as { default?: typeof Store }).default ?? Store
      const store = new StoreCtor<OwnwardElectronStoreSchema>({
        name: 'ownward-settings',
        defaults: { credentials: {}, recentProjects: [] },
      })
      return store.get('recentProjects') ?? []
    }),
  )

  ipc.handle(
    'projects:saveRecent',
    withRedactedIpcErrors(async (rawParams: unknown) => {
      const obj = assertRecord(rawParams, 'projects:saveRecent')
      const projectPath = assertNonEmptyString(obj['path'], 'path', 1024)
      const name = assertNonEmptyString(obj['name'], 'name', 256)
      const StoreCtor =
        (Store as unknown as { default?: typeof Store }).default ?? Store
      const store = new StoreCtor<OwnwardElectronStoreSchema>({
        name: 'ownward-settings',
        defaults: { credentials: {}, recentProjects: [] },
      })
      const list = store.get('recentProjects') ?? []
      const filtered = list.filter((p) => p.path !== projectPath)
      const updated = [{ path: projectPath, name, lastOpenedAt: new Date().toISOString() }, ...filtered].slice(0, 8)
      store.set('recentProjects', updated)
      return updated
    }),
  )

  ipc.handle(
    'harbor:doctor',
    withRedactedIpcErrors(() => runHarborDoctorSummary()),
  )

  const tfService = new DesktopTaskFactoryService({
    getProviderApiKey: async (providerId) => getMainCredentialStore().getSecret(providerId) ?? null,
  })

  ipc.handle(
    'taskFactory:getBudgetStatus',
    withRedactedIpcErrors((rawParams: unknown) => {
      const obj = assertRecord(rawParams, 'taskFactory:getBudgetStatus')
      const repositoryPath = assertNonEmptyString(obj['repositoryPath'], 'repositoryPath', 1024)
      const baseCommit = assertNonEmptyString(obj['baseCommit'], 'baseCommit', 128)
      const outputDir =
        typeof obj['outputDir'] === 'string' && obj['outputDir'].trim().length > 0
          ? obj['outputDir'].trim()
          : undefined
      const runId =
        typeof obj['runId'] === 'string' && obj['runId'].trim().length > 0
          ? obj['runId'].trim()
          : undefined
      return tfService.getBudgetStatus({
        repositoryPath,
        baseCommit,
        ...(outputDir !== undefined ? { outputDir } : {}),
        ...(runId !== undefined ? { runId } : {}),
      })
    }),
  )

  ipc.handle(
    'taskFactory:start',
    withRedactedIpcErrors((rawConfig: unknown) => {
      const obj = assertRecord(rawConfig, 'taskFactory:start')
      const modeRaw = obj['mode']
      if (typeof modeRaw !== 'string' || !VALID_MODES.has(modeRaw as IntelligenceMode)) {
        throw new Error('Invalid IPC mode: expected quick, balanced, or thorough.')
      }
      if (obj['explicitlyApproved'] !== true) {
        throw new Error('Explicit execution approval is required before starting Task Factory.')
      }
      const taskCount = Number(obj['taskCount'])
      const maxRequests = Number(obj['maxRequests'])
      if (!Number.isInteger(taskCount) || taskCount < 1 || taskCount > 20) {
        throw new Error('Invalid IPC taskCount: expected integer between 1 and 20.')
      }
      if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 200) {
        throw new Error('Invalid IPC maxRequests: expected integer between 1 and 200.')
      }
      return tfService.startRun(
        {
          repositoryPath: assertNonEmptyString(obj['repositoryPath'], 'repositoryPath', 1024),
          baseCommit: assertNonEmptyString(obj['baseCommit'], 'baseCommit', 128),
          sourceRepo: assertNonEmptyString(obj['sourceRepo'], 'sourceRepo', 256),
          outputDir: assertNonEmptyString(obj['outputDir'], 'outputDir', 1024),
          runId: assertNonEmptyString(obj['runId'], 'runId', 128),
          taskCount,
          maxRequests,
          ...(typeof obj['maxCostUsd'] === 'number' ? { maxCostUsd: obj['maxCostUsd'] } : {}),
          ...(typeof obj['model'] === 'string' && obj['model'].trim().length > 0
            ? { model: obj['model'].trim() }
            : {}),
          mode: modeRaw as IntelligenceMode,
          resume: obj['resume'] === true,
          skipHarborValidation: obj['skipHarborValidation'] === true,
          explicitlyApproved: true,
        },
        (evt) => {
          for (const win of BrowserWindow.getAllWindows()) {
            win.webContents.send('taskFactory:progress', evt)
          }
        },
      )
    }),
  )

  ipc.handle(
    'taskFactory:cancel',
    withRedactedIpcErrors((rawRunId: unknown) => {
      const runId = assertNonEmptyString(rawRunId, 'runId', 128)
      return tfService.cancelRun(runId)
    }),
  )
}

/**
 * Registers all main-process IPC handlers cleanly using explicit channels.
 */
export function registerIpcHandlers(): void {
  const providers = getMainProviderSettingsService()
  registerValidatedProviderIpcHandlers(
    {
      handle: (channel, listener) => {
        ipcMain.handle(channel, listener)
      },
    },
    providers,
    () => app.getVersion(),
  )
}
