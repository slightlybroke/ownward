import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectRepository } from '../repo/repositoryIntelligence'
import { runVerifierPreflight } from './baselineVerifier'
import { generateVerifiedPatchFromUpdates } from './packaging'
import { RepairPlanSchema } from './schemas'

const execFileAsync = promisify(execFile)

describe('Evidence-first inventory, preflight & baseline behavioral verification', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()
      if (d) await rm(d, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('extracts capability inventory including exports, formats, locales, TODOs, and skipped tests', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-inv-'))
    tempDirs.push(dir)

    await mkdir(join(dir, 'src/locales'), { recursive: true })
    await mkdir(join(dir, 'src/tests'), { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'vitest run' }, devDependencies: { vitest: '^2.0.0' } }))
    await writeFile(
      join(dir, 'src/checks.ts'),
      `// TODO: add streaming support\nexport type Formats = "email" | "base64";\nexport function _email() {}\nexport class Validator {}\n`,
    )
    await writeFile(join(dir, 'src/locales/ja.ts'), `export default function ja() { return {}; }\n`)
    await writeFile(join(dir, 'src/locales/index.ts'), `export { default as ja } from "./ja.js";\n`)
    await writeFile(
      join(dir, 'src/tests/sample.test.ts'),
      `import { test } from "vitest";\ntest.skip("pending case", () => {});\n`,
    )

    const snapshot = await inspectRepository({ repositoryPath: dir })
    expect(snapshot.inventory).toBeDefined()
    expect(snapshot.inventory?.exportedFunctionsAndClasses).toContain('_email')
    expect(snapshot.inventory?.exportedFunctionsAndClasses).toContain('Validator')
    expect(snapshot.inventory?.stringFormats).toContain('base64')
    expect(snapshot.inventory?.supportedLocales).toContain('ja')
    expect(snapshot.inventory?.explicitTodos.length).toBe(1)
    expect(snapshot.inventory?.skippedTests.length).toBe(1)
  })

  it('catches invalid existing API calls on imported namespace during verifier preflight', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-preflight-'))
    tempDirs.push(dir)

    await mkdir(join(dir, 'src/classic/tests'), { recursive: true })
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'demo' }))
    await writeFile(join(dir, 'src/classic/index.ts'), `export function number() { return {}; }\n`)

    const snapshot = await inspectRepository({ repositoryPath: dir })
    const preflight = await runVerifierPreflight({
      snapshot,
      candidate: {
        slug: 'numeric-clamp-check',
        title: 'Add clamp check',
        category: 'transformation',
        rationale: 'Clamp numeric values.',
        targetFiles: ['src/classic/index.ts'],
        existingRelatedTestFiles: [],
        absentFromBaselineConfirmation: 'Not present.',
        estimatedDifficulty: 'medium',
      },
      tests: {
        testFiles: [
          {
            testFileName: 'clamp.test.ts',
            repoRelativeDestinationPath: 'src/classic/tests/clamp.test.ts',
            content: `import { expect, test } from "vitest";\nimport * as z from "../index.js";\ntest("clamp", () => {\n  const s = z.number();\n  expect(z.safeParse(s, 5).success).toBe(true);\n});\n`,
          },
        ],
        failToPassIdentifiers: ['clamp'],
        passToPassTestFiles: [],
        coverageNotes: 'Test clamp.',
      },
    })

    expect(preflight.valid).toBe(false)
    expect(preflight.errors.some((e) => e.includes('safeParse'))).toBe(true)
  })

  it('supports unique whitespace-trimmed fallback in generateVerifiedPatchFromUpdates', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-hunk-'))
    tempDirs.push(dir)

    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src/api.ts'), `export const api = {\n    ulid() { return 1; },\n    xid() { return 2; },\n};\n`)
    await execFileAsync('git', ['init'], { cwd: dir })
    await execFileAsync('git', ['add', '.'], { cwd: dir })
    await execFileAsync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'], { cwd: dir })
    const { stdout: head } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })

    const patch = await generateVerifiedPatchFromUpdates({
      repositoryPath: dir,
      baseCommit: head.trim(),
      fileUpdates: [
        {
          path: 'src/api.ts',
          action: 'patch_hunks',
          hunks: [
            {
              oldText: `  ulid() { return 1; },\n  xid() { return 2; },`,
              newText: `    ulid() { return 1; },\n    semver() { return 3; },\n    xid() { return 2; },`,
            },
          ],
        },
      ],
    })
    expect(patch).toContain('+    semver() { return 3; },')
  })

  it('rejects identical oldText/newText hunks and ambiguous hunks deterministically', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-noop-hunk-'))
    tempDirs.push(dir)

    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src/a.ts'), `const x = 1;\nconst x = 1;\nconst y = 2;\n`)
    await execFileAsync('git', ['init'], { cwd: dir })
    await execFileAsync('git', ['add', '.'], { cwd: dir })
    await execFileAsync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'], { cwd: dir })
    const { stdout: head } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })

    await expect(
      generateVerifiedPatchFromUpdates({
        repositoryPath: dir,
        baseCommit: head.trim(),
        fileUpdates: [
          {
            path: 'src/a.ts',
            action: 'patch_hunks',
            hunks: [{ oldText: 'const y = 2;', newText: 'const y = 2;' }],
          },
        ],
      }),
    ).rejects.toThrow(/No-op hunk/)

    await expect(
      generateVerifiedPatchFromUpdates({
        repositoryPath: dir,
        baseCommit: head.trim(),
        fileUpdates: [
          {
            path: 'src/a.ts',
            action: 'patch_hunks',
            hunks: [{ oldText: 'const x = 1;', newText: 'const x = 2;' }],
          },
        ],
      }),
    ).rejects.toThrow(/Ambiguous hunk/)
  })

  it('allows solution-scoped RepairPlan without instructionMarkdown', () => {
    const parsed = RepairPlanSchema.parse({
      diagnosis: 'Apply missing uniqueItems check inside array case.',
      targetArtifact: 'solution',
      fileUpdates: [
        {
          path: 'packages/zod/src/v4/classic/from-json-schema.ts',
          action: 'patch_hunks',
          hunks: [{ oldText: 'const a = 1;', newText: 'const a = 2;' }],
        },
      ],
      testFiles: [],
    })
    expect(parsed.targetArtifact).toBe('solution')
    expect(parsed.instructionMarkdown).toBeUndefined()
  })
})
