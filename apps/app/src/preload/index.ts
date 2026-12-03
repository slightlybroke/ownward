/**
 * Preload script.
 *
 * Runs in a privileged context with access to both Node and the renderer DOM.
 * Exposes ONLY the narrow, validated API surface defined in the bridge module.
 *
 * Security requirements:
 * - contextIsolation: true  (enforced in main/index.ts)
 * - nodeIntegration: false  (enforced in main/index.ts)
 * - sandbox: true           (enforced in main/index.ts)
 */
import { contextBridge, ipcRenderer } from 'electron'
import type { OwnwardBridge, TaskFactoryProgressPayload } from '../shared/ipc/bridge'

const bridge: OwnwardBridge = {
  platform: process.platform,

  // Application control
  app: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
  },

  // Intelligence provider & credential management (sanitized metadata only returned)
  providers: {
    getSummary: (providerId) => ipcRenderer.invoke('providers:getSummary', providerId),
    connectCredential: (params) => ipcRenderer.invoke('providers:connectCredential', params),
    setBillingTier: (params) => ipcRenderer.invoke('providers:setBillingTier', params),
    removeCredential: (providerId) => ipcRenderer.invoke('providers:removeCredential', providerId),
    testConnection: (providerId) => ipcRenderer.invoke('providers:testConnection', providerId),
    discoverModels: (params) => ipcRenderer.invoke('providers:discoverModels', params),
    setIntelligenceMode: (mode) => ipcRenderer.invoke('providers:setIntelligenceMode', mode),
    selectModel: (params) => ipcRenderer.invoke('providers:selectModel', params),
    restoreRecommendedDefaults: (providerId) =>
      ipcRenderer.invoke('providers:restoreRecommendedDefaults', providerId),
    resolveModelForStage: (params) => ipcRenderer.invoke('providers:resolveModelForStage', params),
  },

  projects: {
    pickDirectory: () => ipcRenderer.invoke('projects:pickDirectory'),
    inspect: (params) => ipcRenderer.invoke('projects:inspect', params),
    loadVerificationReport: (outputDir) =>
      ipcRenderer.invoke('projects:loadVerificationReport', outputDir),
    getRecent: () => ipcRenderer.invoke('projects:getRecent'),
    saveRecent: (params) => ipcRenderer.invoke('projects:saveRecent', params),
  },

  harbor: {
    doctor: () => ipcRenderer.invoke('harbor:doctor'),
  },

  taskFactory: {
    getBudgetStatus: (params) => ipcRenderer.invoke('taskFactory:getBudgetStatus', params),
    start: (config) => ipcRenderer.invoke('taskFactory:start', config),
    cancel: (runId) => ipcRenderer.invoke('taskFactory:cancel', runId),
    onProgress: (listener) => {
      const wrapped = (_event: unknown, payload: TaskFactoryProgressPayload): void => {
        listener(payload)
      }
      ipcRenderer.on('taskFactory:progress', wrapped)
      return () => {
        ipcRenderer.removeListener('taskFactory:progress', wrapped)
      }
    },
  },
}

contextBridge.exposeInMainWorld('ownward', bridge)
