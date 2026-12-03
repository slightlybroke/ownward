import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { applyAstAnchorEdits, discoverSourceAnchors } from './astEditor'
import { invalidateCandidateStageAudited } from './checkpoints'
import { generateVerifiedPatchFromUpdates } from './packaging'

const execFileAsync = promisify(execFile)

describe('Deterministic AST anchor editor & audited checkpoint invalidation', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const d = tempDirs.pop()
      if (d) await rm(d, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('discovers switch_case and function anchors, verifies hashes, detects overlaps/syntax errors, and generates a clean git patch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-ast-'))
    tempDirs.push(dir)

    const src = [
      'export function convert(type: string): string {',
      '  switch (type) {',
      '    case "string": {',
      '      return "str";',
      '    }',
      '    case "array": {',
      '      return "arr";',
      '    }',
      '    default:',
      '      return "unknown";',
      '  }',
      '}',
      '',
    ].join('\n')

    const anchors = discoverSourceAnchors('src/conv.ts', src)
    const arrayCase = anchors.find((a) => a.anchorId === 'switch_case:"array"')
    expect(arrayCase).toBeDefined()
    expect(arrayCase?.startLine).toBe(6)

    // Hash mismatch rejected
    expect(() =>
      applyAstAnchorEdits({
        filePath: 'src/conv.ts',
        originalContent: src,
        edits: [
          {
            anchorId: 'switch_case:"array"',
            operation: 'insert_after',
            expectedContentHash: '0'.repeat(64),
            code: '// extra',
          },
        ],
      }),
    ).toThrow(/hash mismatch/i)

    // Syntax error rejected
    expect(() =>
      applyAstAnchorEdits({
        filePath: 'src/conv.ts',
        originalContent: src,
        edits: [
          {
            anchorId: 'switch_case:"array"',
            operation: 'replace_span',
            code: 'case "array": { const x = ; }',
          },
        ],
      }),
    ).toThrow(/syntax error/i)

    // Overlapping edits rejected
    expect(() =>
      applyAstAnchorEdits({
        filePath: 'src/conv.ts',
        originalContent: src,
        edits: [
          { anchorId: 'function:convert', operation: 'replace_span', code: 'export function convert() { return "x"; }' },
          { anchorId: 'switch_case:"array"', operation: 'insert_after', code: '// inside convert' },
        ],
      }),
    ).toThrow(/Overlapping AST edits/)

    // Valid ast_edits generates a verified git patch
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(join(dir, 'src/conv.ts'), src, 'utf8')
    await execFileAsync('git', ['init'], { cwd: dir })
    await execFileAsync('git', ['add', '.'], { cwd: dir })
    await execFileAsync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'init'], {
      cwd: dir,
    })
    const { stdout: head } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: dir })

    const patch = await generateVerifiedPatchFromUpdates({
      repositoryPath: dir,
      baseCommit: head.trim(),
      fileUpdates: [
        {
          path: 'src/conv.ts',
          action: 'ast_edits',
          astEdits: [
            {
              anchorId: 'switch_case:"array"',
              operation: 'replace_span',
              expectedContentHash: arrayCase!.contentHash,
              code: 'case "array": {\n      return "arr_v2";\n    }',
            },
          ],
        },
      ],
    })
    expect(patch).toContain('-      return "arr";')
    expect(patch).toContain('+      return "arr_v2";')
  })

  it('handles Unicode content and multiple non-overlapping AST edits in one file', () => {
    const src = [
      '// 日本語コメント 🚀 café',
      'export function alpha(x: number): number {',
      '  return x + 1;',
      '}',
      'export function beta(s: string): string {',
      '  return s + "✓";',
      '}',
      '',
    ].join('\n')

    const anchors = discoverSourceAnchors('src/unicode.ts', src)
    const a1 = anchors.find((a) => a.anchorId === 'function:alpha')!
    const a2 = anchors.find((a) => a.anchorId === 'function:beta')!
    expect(a1).toBeDefined()
    expect(a2).toBeDefined()

    const updated = applyAstAnchorEdits({
      filePath: 'src/unicode.ts',
      originalContent: src,
      edits: [
        {
          anchorId: 'function:alpha',
          operation: 'replace_span',
          expectedContentHash: a1.contentHash,
          code: 'export function alpha(x: number): number {\n  return x + 2;\n}',
        },
        {
          anchorId: 'function:beta',
          operation: 'insert_after',
          expectedContentHash: a2.contentHash,
          code: 'export function gamma(): number { return 42; }',
        },
      ],
    })
    expect(updated).toContain('return x + 2;')
    expect(updated).toContain('export function gamma(): number { return 42; }')
    expect(updated).toContain('// 日本語コメント 🚀 café')
  })

  it('records auditable stage invalidation without erasing repairHistory', () => {
    const initial = {
      slug: 'sample-task',
      outcomeStatus: 'already_present_in_baseline' as const,
      outcomeReason: 'false positive',
      repairHistory: [{ attempt: 1, category: 'nop_unexpected_pass', diagnosis: 'prior attempt', timestamp: '2026-11-28T00:00:00Z' }],
      tests: {
        runId: 'r1',
        sourceRepo: 'colinhacks/zod',
        baseCommit: 'abc',
        stage: 'test_generation',
        inputHash: 'a'.repeat(16),
        outputHash: 'b'.repeat(16),
        providerId: 'gemini',
        model: 'gemini-3.8-flash',
        promptVersion: '2026-11-28.1',
        validationStatus: 'valid' as const,
        timestamp: '2026-11-28T00:00:00Z',
        data: {
          testFiles: [],
          failToPassIdentifiers: ['t1'],
          passToPassTestFiles: ['p1'],
          coverageNotes: 'notes',
        },
      },
    }

    const updated = invalidateCandidateStageAudited(
      initial,
      'test_generation',
      'Regenerate with stronger verifier model',
      'operator',
    )
    expect(updated.tests).toBeUndefined()
    expect(updated.outcomeStatus).toBeUndefined()
    expect(updated.repairHistory).toHaveLength(1)
    expect(updated.invalidationLog).toHaveLength(1)
    expect(updated.invalidationLog?.[0]?.previousOutputHash).toBe('b'.repeat(16))
  })
})
