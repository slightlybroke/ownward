import {
  maskApiKey,
  type BillingTierDeclaration,
  type CredentialStatus,
} from '@ownward/core'

export type LinuxSafeStorageBackend =
  | 'basic_text'
  | 'gnome_libsecret'
  | 'kwallet'
  | 'kwallet5'
  | 'kwallet6'
  | 'unknown'

export interface SafeStorageBackend {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): LinuxSafeStorageBackend | string
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface StoredCredentialRecord {
  readonly cipherTextBase64: string
  readonly maskedHint: string
  readonly billingTier: BillingTierDeclaration
  readonly updatedAt: string
}

export interface EncryptedCredentialPersistence {
  get(providerId: string): StoredCredentialRecord | undefined
  set(providerId: string, record: StoredCredentialRecord): void
  delete(providerId: string): void
}

/**
 * OS-backed encrypted credential store for Electron Main process.
 * Rejects insecure encryption fallbacks (including Linux `basic_text` / `unknown`
 * backends even when `isEncryptionAvailable()` returns true).
 * Raw keys remain strictly in Main process memory.
 */
export class MainCredentialStore {
  constructor(
    private readonly safeStorage: SafeStorageBackend,
    private readonly persistence: EncryptedCredentialPersistence,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  private assertStrongEncryptionAvailable(operation: 'store' | 'decrypt'): void {
    if (!this.safeStorage.isEncryptionAvailable()) {
      throw new Error(
        `OS-backed encryption (Electron safeStorage) is unavailable to ${operation} credentials safely.`,
      )
    }

    if (this.platform === 'linux' && typeof this.safeStorage.getSelectedStorageBackend === 'function') {
      const backend = this.safeStorage.getSelectedStorageBackend()
      if (backend === 'basic_text' || backend === 'unknown') {
        throw new Error(
          `Insecure Linux safeStorage backend "${backend}" is rejected; configure libsecret or KWallet before storing credentials.`,
        )
      }
    }
  }

  setCredential(params: {
    readonly providerId: string
    readonly apiKey: string
    readonly billingTier?: BillingTierDeclaration
  }): CredentialStatus {
    const trimmedKey = params.apiKey.trim()
    if (!trimmedKey) {
      throw new Error('API key cannot be empty.')
    }

    this.assertStrongEncryptionAvailable('store')

    const encrypted = this.safeStorage.encryptString(trimmedKey)
    const updatedAt = new Date().toISOString()
    const maskedHint = maskApiKey(trimmedKey)
    const billingTier = params.billingTier ?? 'unknown'

    this.persistence.set(params.providerId, {
      cipherTextBase64: encrypted.toString('base64'),
      maskedHint,
      billingTier,
      updatedAt,
    })

    return {
      providerId: params.providerId,
      configured: true,
      source: 'safeStorage',
      maskedHint,
      storageBackend: 'electron-safeStorage',
      billingTier,
      updatedAt,
    }
  }

  /**
   * Decrypts the stored credential for Main-process provider calls only.
   * Never forward the returned string to preload or renderer IPC.
   */
  getSecret(providerId: string): string | undefined {
    const record = this.persistence.get(providerId)
    if (!record) return undefined
    this.assertStrongEncryptionAvailable('decrypt')
    const buf = Buffer.from(record.cipherTextBase64, 'base64')
    return this.safeStorage.decryptString(buf)
  }

  updateBillingTier(providerId: string, billingTier: BillingTierDeclaration): CredentialStatus {
    const record = this.persistence.get(providerId)
    if (!record) {
      return {
        providerId,
        configured: false,
        source: 'none',
        storageBackend: 'none',
        billingTier,
      }
    }

    const updatedAt = new Date().toISOString()
    this.persistence.set(providerId, {
      ...record,
      billingTier,
      updatedAt,
    })

    return {
      providerId,
      configured: true,
      source: 'safeStorage',
      maskedHint: record.maskedHint,
      storageBackend: 'electron-safeStorage',
      billingTier,
      updatedAt,
    }
  }

  removeCredential(providerId: string): CredentialStatus {
    this.persistence.delete(providerId)
    return {
      providerId,
      configured: false,
      source: 'none',
      storageBackend: 'none',
      billingTier: 'unknown',
    }
  }

  getStatus(providerId: string): CredentialStatus {
    const record = this.persistence.get(providerId)
    if (!record) {
      return {
        providerId,
        configured: false,
        source: 'none',
        storageBackend: 'none',
        billingTier: 'unknown',
      }
    }

    return {
      providerId,
      configured: true,
      source: 'safeStorage',
      maskedHint: record.maskedHint,
      storageBackend: 'electron-safeStorage',
      billingTier: record.billingTier,
      updatedAt: record.updatedAt,
    }
  }
}
