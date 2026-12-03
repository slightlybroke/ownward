import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { extractVerifierFailureDetails } from './validator'

describe('extractVerifierFailureDetails', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()!
      await rm(d, { recursive: true, force: true })
    }
  })

  it('extracts Vitest assertion failure messages from verifier/feature.json cleanly', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-harbor-val-'))
    tempDirs.push(dir)
    await mkdir(join(dir, 'verifier'), { recursive: true })
    await writeFile(
      join(dir, 'verifier', 'feature.json'),
      JSON.stringify({
        success: false,
        testResults: [
          {
            name: '/workspace/packages/zod/src/v4/core/tests/clamp.test.ts',
            assertionResults: [
              {
                fullName: 'z.clamp numbers',
                status: 'failed',
                failureMessages: ['TypeError: __vite_ssr_import_1__.number is not a function'],
              },
            ],
          },
        ],
      }),
      'utf8',
    )

    const out = await extractVerifierFailureDetails(dir)
    expect(out).toBeDefined()
    expect(out).toContain('[feature failures]')
    expect(out).toContain('TypeError: __vite_ssr_import_1__.number is not a function')
  })
})
