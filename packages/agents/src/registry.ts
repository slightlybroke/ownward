import type { AgentDiscoverOptions, AgentDiscoveryInfo, CodingAgentAdapter } from './types'

/**
 * Registry of provider-independent coding-agent adapters (e.g. Gemini CLI).
 */
export class CodingAgentRegistry {
  private readonly adapters = new Map<string, CodingAgentAdapter>()

  register(adapter: CodingAgentAdapter): void {
    this.adapters.set(adapter.id, adapter)
  }

  get(id: string): CodingAgentAdapter | undefined {
    return this.adapters.get(id)
  }

  list(): readonly CodingAgentAdapter[] {
    return [...this.adapters.values()]
  }

  async discoverAll(options?: AgentDiscoverOptions): Promise<readonly AgentDiscoveryInfo[]> {
    return Promise.all([...this.adapters.values()].map((a) => a.discover(options)))
  }
}
