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
import type { OwnwardBridge } from '../shared/ipc/bridge'

const bridge: OwnwardBridge = {
  platform: process.platform,

  // Application control
  app: {
    getVersion: () => ipcRenderer.invoke('app:getVersion'),
  },
}

contextBridge.exposeInMainWorld('ownward', bridge)
