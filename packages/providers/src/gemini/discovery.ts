import type { ModelCapabilityMetadata, ProviderPrivacyNotice, BillingTierDeclaration } from '@ownward/core'
import type { ApiModelSnapshot } from './registry'
import { buildGeminiModelMetadata, normalizeGeminiModelId } from './registry'

export interface GeminiPagerLike<T> extends AsyncIterable<T> {
  readonly page?: readonly T[]
  hasNextPage?(): boolean
  nextPage?(): Promise<unknown>
}

export interface GeminiModelClientLike {
  models: {
    list(params?: { config?: { pageSize?: number; httpOptions?: { timeout?: number } } }): Promise<GeminiPagerLike<ApiModelSnapshot>>
    get(params: { model: string; config?: { httpOptions?: { timeout?: number } } }): Promise<ApiModelSnapshot>
  }
}

export interface GeminiModelListOutcome {
  readonly models: readonly ModelCapabilityMetadata[]
  readonly pageRequests: number
  readonly refreshedAt: string
}

export class GeminiModelDiscoveryService {
  private cachedModels: ModelCapabilityMetadata[] | null = null
  private lastRefreshedAt: string | null = null
  private lastPageRequests = 0

  constructor(private readonly getClient: () => GeminiModelClientLike) {}

  getLastRefreshedAt(): string | null {
    return this.lastRefreshedAt
  }

  getLastPageRequests(): number {
    return this.lastPageRequests
  }

  getCachedModel(modelId: string): ModelCapabilityMetadata | undefined {
    const normalized = normalizeGeminiModelId(modelId)
    return this.cachedModels?.find((m) => m.normalizedId === normalized)
  }

  async listModelsDetailed(options?: {
    readonly refresh?: boolean
    readonly compatibleOnly?: boolean
    readonly timeoutMs?: number
  }): Promise<GeminiModelListOutcome> {
    if (!options?.refresh && this.cachedModels !== null && this.lastRefreshedAt !== null) {
      const models = options?.compatibleOnly
        ? this.cachedModels.filter((m) => m.compatibility.compatible)
        : this.cachedModels
      return {
        models,
        pageRequests: 0,
        refreshedAt: this.lastRefreshedAt,
      }
    }

    const client = this.getClient()
    const pager = await client.models.list({
      config: {
        pageSize: 50,
        ...(options?.timeoutMs !== undefined ? { httpOptions: { timeout: options.timeoutMs } } : {}),
      },
    })

    const discovered: ModelCapabilityMetadata[] = []
    let pageRequests = 1

    if (Array.isArray(pager.page) && typeof pager.hasNextPage === 'function' && typeof pager.nextPage === 'function') {
      let currentPage: readonly ApiModelSnapshot[] = pager.page
      while (true) {
        for (const rawModel of currentPage) {
          if (!rawModel.name) continue
          discovered.push(
            buildGeminiModelMetadata({
              apiModel: rawModel,
              availableOnAccount: true,
            }),
          )
        }
        if (!pager.hasNextPage()) break
        await pager.nextPage()
        pageRequests += 1
        currentPage = pager.page ?? []
      }
    } else {
      for await (const rawModel of pager) {
        if (!rawModel.name) continue
        discovered.push(
          buildGeminiModelMetadata({
            apiModel: rawModel,
            availableOnAccount: true,
          }),
        )
      }
    }

    const refreshedAt = new Date().toISOString()
    this.cachedModels = discovered
    this.lastRefreshedAt = refreshedAt
    this.lastPageRequests = pageRequests

    return {
      models: options?.compatibleOnly
        ? discovered.filter((m) => m.compatibility.compatible)
        : discovered,
      pageRequests,
      refreshedAt,
    }
  }

  async listModels(options?: {
    readonly refresh?: boolean
    readonly compatibleOnly?: boolean
    readonly timeoutMs?: number
  }): Promise<readonly ModelCapabilityMetadata[]> {
    const res = await this.listModelsDetailed(options)
    return res.models
  }

  async getModel(modelId: string, timeoutMs?: number): Promise<ModelCapabilityMetadata> {
    const normalized = normalizeGeminiModelId(modelId)
    const client = this.getClient()
    const raw = await client.models.get({
      model: normalized,
      ...(timeoutMs !== undefined ? { config: { httpOptions: { timeout: timeoutMs } } } : {}),
    })
    return buildGeminiModelMetadata({
      apiModel: raw,
      modelId: normalized,
      availableOnAccount: true,
    })
  }
}

export function getGeminiPrivacyNotice(billingTier: BillingTierDeclaration): ProviderPrivacyNotice {
  const paidGuidance =
    'Using Google Gemini API Paid Tier is recommended for private codebases because Google Terms state Paid Tier inputs and outputs are not used to improve Google products (external processing and safety/abuse handling still apply).'

  switch (billingTier) {
    case 'paid':
      return {
        providerId: 'gemini',
        billingTier,
        summary:
          'Account declared as Paid Tier: per official Google API Terms, submitted prompts and outputs are not used to improve Google products, though requests are still processed on Google servers.',
        paidTierGuidance: paidGuidance,
        sourceUrl: 'https://ai.google.dev/gemini-api/terms',
      }
    case 'free':
      return {
        providerId: 'gemini',
        billingTier,
        summary:
          'Account declared as Free Tier: per official Google API Terms, Google uses Free Tier content to improve its products. Do not submit sensitive proprietary source code on Free Tier.',
        paidTierGuidance: paidGuidance,
        sourceUrl: 'https://ai.google.dev/gemini-api/terms',
      }
    default:
      return {
        providerId: 'gemini',
        billingTier: 'unknown',
        summary:
          'Billing tier is not yet confirmed. Until confirmed in AI Studio, treat this key conservatively: Free Tier allows Google to use inputs to improve products, whereas Paid Tier does not.',
        paidTierGuidance: paidGuidance,
        sourceUrl: 'https://ai.google.dev/gemini-api/terms',
      }
  }
}
