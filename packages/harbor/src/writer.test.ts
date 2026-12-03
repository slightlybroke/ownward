import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { HARBOR_SCHEMA_VERSION } from './types'
import { HarborTaskPackageWriter } from './writer'

describe('HarborTaskPackageWriter', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
    tempDirs.length = 0
  })

  it('writes complete Harbor task structure with LF line endings and extra files', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ownward-harbor-test-'))
    tempDirs.push(base)

    const writer = new HarborTaskPackageWriter(base)
    const taskDir = await writer.write({
      taskSlug: 'sample-task',
      instruction: '# Implement feature\r\nDetails here.\r\n',
      solutionPatch: 'diff --git a/a.ts b/a.ts\r\n',
      failToPass: ['tests/feature.test.ts'],
      passToPass: ['tests/existing.test.ts'],
      testScript: '#!/usr/bin/env bash\r\necho 1 > /logs/verifier/reward.txt\r\n',
      solveScript: '#!/usr/bin/env bash\r\ngit apply /solution/solution.patch\r\n',
      extraTestFiles: {
        'feature.test.ts': 'export const ok = true\r\n',
      },
      dockerfile: 'FROM node:24-slim\r\n',
      toml: {
        schema_version: HARBOR_SCHEMA_VERSION,
        task: { name: 'ownward/sample-task', authors: [{ name: 'Ownward' }] },
        metadata: {
          description: 'Sample',
          difficulty_explanation: 'Sample',
          category: 'feature-development',
          tags: ['test'],
          source_repo: 'colinhacks/zod',
          base_commit: 'e8e206fa33ac5fe7ce20a2beb12d57b1cb3df653',
          license: 'MIT',
        },
        environment: { network_mode: 'no-network', cpus: 2, memory_mb: 2048 },
        agent: { timeout_sec: 120 },
        verifier: { timeout_sec: 120 },
      },
    })

    const testSh = await readFile(join(taskDir, 'tests', 'test.sh'), 'utf8')
    expect(testSh).not.toContain('\r\n')
    expect(await readFile(join(taskDir, 'tests', 'feature.test.ts'), 'utf8')).toBe(
      'export const ok = true\n',
    )
    expect(JSON.parse(await readFile(join(taskDir, 'tests', 'fail_to_pass.json'), 'utf8'))).toEqual([
      'tests/feature.test.ts',
    ])
  })

  it('rejects path traversal in extraTestFiles', async () => {
    const base = await mkdtemp(join(tmpdir(), 'ownward-harbor-test-'))
    tempDirs.push(base)

    const writer = new HarborTaskPackageWriter(base)
    await expect(
      writer.write({
        taskSlug: 'bad-task',
        instruction: '# Test',
        solutionPatch: '',
        failToPass: [],
        passToPass: [],
        testScript: '#!/usr/bin/env bash\n',
        solveScript: '#!/usr/bin/env bash\n',
        extraTestFiles: { '../../escape.txt': 'bad' },
        dockerfile: 'FROM node:24-slim\n',
        toml: {
          schema_version: HARBOR_SCHEMA_VERSION,
          task: { name: 'ownward/bad-task', authors: [{ name: 'Ownward' }] },
          metadata: {
            description: 'Bad',
            difficulty_explanation: 'Bad',
            category: 'test',
            tags: [],
            source_repo: 'colinhacks/zod',
            base_commit: 'e8e206fa33ac5fe7ce20a2beb12d57b1cb3df653',
            license: 'MIT',
          },
          environment: { network_mode: 'no-network', cpus: 1, memory_mb: 1024 },
          agent: { timeout_sec: 60 },
          verifier: { timeout_sec: 60 },
        },
      }),
    ).rejects.toThrow(/Unsafe relative path/)
  })
})
