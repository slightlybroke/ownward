import { describe, expect, it } from 'vitest'
import { GeminiProvider, type GeminiClientLike } from '@ownward/providers'
import { registerValidatedProviderIpcHandlers } from '../ipc/registry'
import {
  MainCredentialStore,
  type EncryptedCredentialPersistence,
  type SafeStorageBackend,
  type StoredCredentialRecord,
} from '../security/credentialStore'
import {
  ProviderSettingsService,
  type PersistedProviderSettings,
} from './providerSettings'

function createInMemoryCredentialStore(
  encryptionAvailable = true,
  backendName = 'gnome_libsecret',
  platform: NodeJS.Platform = 'win32',
) {
  const map = new Map<string, StoredCredentialRecord>()
  const persistence: EncryptedCredentialPersistence = {
    get: (id) => map.get(id),
    set: (id, rec) => map.set(id, rec),
    delete: (id) => {
      map.delete(id)
    },
  }
  const backend: SafeStorageBackend = {
    isEncryptionAvailable: () => encryptionAvailable,
    getSelectedStorageBackend: () => backendName,
    encryptString: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
    decryptString: (buf) => buf.toString('utf8').replace(/^ENC:/, ''),
  }
  return { store: new MainCredentialStore(backend, persistence, platform), rawMap: map }
}

describe('MainCredentialStore, IPC validation, and ProviderSettingsService', () => {
  it('refuses insecure fallback when OS safeStorage encryption is unavailable', () => {
    const { store } = createInMemoryCredentialStore(false)
    expect(() =>
      store.setCredential({ providerId: 'gemini', apiKey: 'AIzaTestSecret9999' }),
    ).toThrow(/unavailable/i)
  })

  it('explicitly rejects Linux basic_text and unknown backends even when isEncryptionAvailable() returns true', () => {
    const { store: basicStore } = createInMemoryCredentialStore(true, 'basic_text', 'linux')
    expect(() =>
      basicStore.setCredential({ providerId: 'gemini', apiKey: 'AIzaLinuxWeakTest1234' }),
    ).toThrow(/basic_text/i)

    const { store: unknownStore } = createInMemoryCredentialStore(true, 'unknown', 'linux')
    expect(() =>
      unknownStore.setCredential({ providerId: 'gemini', apiKey: 'AIzaLinuxUnknownTest1234' }),
    ).toThrow(/unknown/i)

    const { store: libsecretStore } = createInMemoryCredentialStore(true, 'gnome_libsecret', 'linux')
    const ok = libsecretStore.setCredential({ providerId: 'gemini', apiKey: 'AIzaLinuxGood1234' })
    expect(ok.configured).toBe(true)
  })

  it('encrypts secrets at rest, never exposes raw keys in status, and supports replace/remove', () => {
    const { store, rawMap } = createInMemoryCredentialStore(true)
    const status = store.setCredential({
      providerId: 'gemini',
      apiKey: 'AIzaSecretValue1234',
      billingTier: 'paid',
    })

    expect(status.configured).toBe(true)
    expect(status.maskedHint).toBe('••••1234')
    expect(status.source).toBe('safeStorage')
    expect(JSON.stringify(status)).not.toContain('AIzaSecretValue1234')
    expect(rawMap.get('gemini')?.cipherTextBase64).not.toBe('AIzaSecretValue1234')
    expect(store.getSecret('gemini')).toBe('AIzaSecretValue1234')

    const cleared = store.removeCredential('gemini')
    expect(cleared.configured).toBe(false)
    expect(store.getSecret('gemini')).toBeUndefined()
  })

  it('validates IPC arguments, blocks secret echo, and redacts sensitive errors', async () => {
    const { store } = createInMemoryCredentialStore(true)
    let persisted: PersistedProviderSettings | undefined
    const service = new ProviderSettingsService(
      store,
      {
        get: () => persisted,
        set: (next) => {
          persisted = next
        },
      },
      new GeminiProvider({
        getApiKey: () => store.getSecret('gemini'),
        clientFactory: () => {
          throw new Error('upstream ?key=AIzaSensitiveIpcLeak12345 failed')
        },
      }),
    )

    const handlers = new Map<string, (_event: unknown, ...args: unknown[]) => Promise<unknown>>()
    registerValidatedProviderIpcHandlers(
      {
        handle: (channel: string, listener: (_event: unknown, ...args: unknown[]) => unknown) => {
          handlers.set(channel, async (evt, ...args) => listener(evt, ...args))
        },
      },
      service,
      () => '0.1.0',
    )

    const connect = handlers.get('providers:connectCredential')!
    await expect(connect(null, { providerId: 'bad', apiKey: 'AIza12345' })).rejects.toThrow(
      /Invalid IPC providerId/,
    )
    await expect(connect(null, { providerId: 'gemini', apiKey: '   ' })).rejects.toThrow(
      /Invalid IPC field "apiKey"/,
    )

    const status = await connect(null, {
      providerId: 'gemini',
      apiKey: 'AIzaSensitiveIpcLeak12345',
      billingTier: 'paid',
    })
    expect(JSON.stringify(status)).not.toContain('AIzaSensitiveIpcLeak12345')

    const summary = await handlers.get('providers:getSummary')!(null, 'gemini')
    expect(JSON.stringify(summary)).not.toContain('AIzaSensitiveIpcLeak12345')

    // Error returned from discoverModels must redact key strings
    await expect(handlers.get('providers:discoverModels')!(null, { refresh: true })).rejects.toThrow(
      /\[REDACTED\]/,
    )
    try {
      await handlers.get('providers:discoverModels')!(null, { refresh: true })
    } catch (err) {
      expect((err as Error).message).not.toContain('AIzaSensitiveIpcLeak12345')
    }
  })

  it('supports Model Explorer discovery, mode updates, default restore, and safe fallback resolution', async () => {
    const { store } = createInMemoryCredentialStore(true)
    store.setCredential({ providerId: 'gemini', apiKey: 'AIzaTestKey1234' })

    let persisted: PersistedProviderSettings | undefined
    const mockClient: GeminiClientLike = {
      models: {
        list: async () => {
          async function* gen() {
            yield {
              name: 'models/gemini-4-hydrogen',
              displayName: 'Gemini 4 Hydrogen',
              supportedActions: ['generateContent'],
              thinking: true,
            }
            yield {
              name: 'models/gemini-3.8-flash',
              displayName: 'Gemini 3.8 Flash',
              supportedActions: ['generateContent'],
              thinking: true,
            }
          }
          return gen()
        },
        get: async ({ model }) => ({ name: `models/${model}`, supportedActions: ['generateContent'] }),
        generateContent: async () =>
          ({
            candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }],
          }) as unknown as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>,
        generateContentStream: async () => {
          async function* gen() {
            yield {
              candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'ok' }] } }],
            } as unknown as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>
          }
          return gen()
        },
      },
    }

    const service = new ProviderSettingsService(
      store,
      {
        get: () => persisted,
        set: (next) => {
          persisted = next
        },
      },
      new GeminiProvider({
        getApiKey: () => store.getSecret('gemini'),
        clientFactory: () => mockClient,
      }),
    )

    const conn = await service.testConnection('gemini')
    expect(conn.ok).toBe(true)
    expect(conn.modelCount).toBe(2)

    const custom = service.selectModel('gemini', 'models/nonexistent-model')
    expect(custom.configuredModel).toBe('nonexistent-model')

    const res = await service.resolveModelForStage({ providerId: 'gemini' })
    expect(res.status).toBe('confirmation_required')

    const restored = service.restoreRecommendedDefaults('gemini')
    expect(restored.configuredModel).toBe('gemini-4-hydrogen')
    expect(restored.mode).toBe('balanced')
  })
})
