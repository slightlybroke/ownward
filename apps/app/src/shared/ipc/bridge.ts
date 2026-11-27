/**
 * Shared IPC bridge type contract.
 *
 * This interface is the single source of truth for the renderer-to-main
 * communication surface. Types here must be kept in sync with the preload
 * implementation and the ipcMain handlers in the main process.
 */
export interface OwnwardBridge {
  readonly platform: NodeJS.Platform

  readonly app: {
    getVersion(): Promise<string>
  }
}

declare global {
  interface Window {
    ownward: OwnwardBridge
  }
}
