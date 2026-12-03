import { describe, expect, it } from 'vitest'
import { serializeToml } from './toml'
import { HARBOR_SCHEMA_VERSION } from './types'

describe('serializeToml', () => {
  it('emits Harbor 0.25.x compliant task.toml with base_commit in metadata', () => {
    const output = serializeToml({
      schema_version: HARBOR_SCHEMA_VERSION,
      task: {
        name: 'ownward/zod-semver',
        authors: [{ name: 'Ownward', email: 'team@ownward.dev' }],
      },
      metadata: {
        description: 'Add z.semver() validation',
        difficulty_explanation: 'Requires SemVer 2.0.0 parsing and Zod v4 format integration',
        category: 'feature-development',
        tags: ['typescript', 'zod'],
        source_repo: 'colinhacks/zod',
        base_commit: 'e8e206fa33ac5fe7ce20a2beb12d57b1cb3df653',
        license: 'MIT',
      },
      environment: {
        os: 'linux',
        network_mode: 'no-network',
        cpus: 2,
        memory_mb: 4096,
      },
      agent: { timeout_sec: 300 },
      verifier: { timeout_sec: 300, environment_mode: 'shared' },
    })

    expect(output).toContain('schema_version = "1.4"')
    expect(output).toContain('name = "ownward/zod-semver"')
    expect(output).toContain('base_commit = "e8e206fa33ac5fe7ce20a2beb12d57b1cb3df653"')
    expect(output).toContain('source_repo = "colinhacks/zod"')
    expect(output).toContain('network_mode = "no-network"')
    expect(output).toContain('environment_mode = "shared"')
  })
})
