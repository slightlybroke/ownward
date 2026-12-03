import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectLocalProject, loadVerificationReportBundle } from './projectService'

const tempDirs: string[] = []
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
})

describe('Desktop projectService', () => {
  it('assesses a local project directory and attaches voice brief safely', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ownward-app-proj-'))
    tempDirs.push(dir)
    await mkdir(join(dir, 'src'), { recursive: true })
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({ name: 'demo-app', devDependencies: { vitest: '^2.0.0' } }),
      'utf8',
    )
    await writeFile(join(dir, 'src', 'index.ts'), 'export const ok = true;\n', 'utf8')
    await writeFile(join(dir, 'src', 'index.test.ts'), 'export {}\n', 'utf8')

    const report = await inspectLocalProject({
      projectPath: dir,
      voiceTranscript: 'We are building a billing portal for freelancers.',
    })
    expect(report.projectName).toBe('demo-app')
    expect(report.language).toBe('TypeScript / JavaScript')
    expect(report.testRunner).toBe('vitest')
    expect(report.sourceFileCount).toBe(1)
    expect(report.testFileCount).toBe(1)
    expect(report.voiceBrief?.transcript).toContain('billing portal')
  })

  it('loads Harbor factory-evidence.json into understandable verification summaries', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'ownward-app-rep-'))
    tempDirs.push(outDir)
    await mkdir(join(outDir, 'sample-task'), { recursive: true })
    await writeFile(join(outDir, 'sample-task', 'instruction.md'), '# Sample Task\nAdd clamp.', 'utf8')
    await writeFile(
      join(outDir, 'factory-evidence.json'),
      JSON.stringify({
        runId: 'run-1',
        sourceRepo: 'colinhacks/zod',
        baseCommit: 'abc123',
        tasks: [
          {
            slug: 'sample-task',
            title: 'Sample Task',
            category: 'validation',
            validated: true,
            acceptanceStatus: 'accepted',
            harborSummary: {
              nopReward: 0,
              oracleReward: 1,
              regressionPassed: 10,
              regressionTotal: 10,
              featurePassed: 3,
              featureTotal: 3,
            },
          },
        ],
        rejectedTasks: [],
      }),
      'utf8',
    )

    const bundle = await loadVerificationReportBundle(outDir)
    expect(bundle.acceptedCount).toBe(1)
    expect(bundle.rejectedCount).toBe(0)
    expect(bundle.tasks[0]?.oracleReward).toBe(1)
    expect(bundle.tasks[0]?.summary).toContain('Passed independent Harbor validation')
  })
})
