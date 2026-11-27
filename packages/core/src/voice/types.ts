/**
 * Voice abstraction interfaces.
 *
 * Speech recognition and synthesis are designed as replaceable interfaces.
 * No implementation is assumed at this layer â€” providers are injected by
 * the application or CLI layer.
 */

export interface SpeechRecognizer {
  /** Returns true if microphone permission has been granted. */
  hasPermission(): Promise<boolean>
  /** Begins listening. Resolves when the user stops speaking. */
  listen(signal: AbortSignal): Promise<string>
}

export interface SpeechSynthesizer {
  /** Speaks the provided text. Resolves when speech is complete. */
  speak(text: string, signal: AbortSignal): Promise<void>
  /** Immediately stops any in-progress speech. */
  stop(): void
}
