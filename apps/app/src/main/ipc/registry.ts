/**
 * IPC handler registry.
 *
 * All IPC channels are registered here from narrow, validated handler modules.
 * No handler may expose unrestricted shell execution or filesystem access.
 */
export function registerIpcHandlers(): void {
  // Handlers are imported and registered as the application matures.
  // Each module exposes a narrow, validated surface via ipcMain.handle().
}
