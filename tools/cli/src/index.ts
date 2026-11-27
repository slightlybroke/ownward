#!/usr/bin/env node
/**
 * Ownward CLI
 *
 * Provides command-line access to the Coding Task Factory pipeline.
 * The CLI and desktop application share the same underlying engine.
 *
 * Usage:
 *   ownward task-factory --repo <path> --commit <sha> --output <dir>
 */

import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  args: process.argv.slice(2),
  options: {
    repo: { type: 'string' },
    commit: { type: 'string' },
    output: { type: 'string' },
    count: { type: 'string', default: '5' },
    provider: { type: 'string', default: 'anthropic' },
    help: { type: 'boolean', short: 'h', default: false },
  },
  allowPositionals: true,
  strict: false,
})

const command = positionals[0]

if (values.help === true || command === undefined) {
  printHelp()
  process.exit(0)
}

switch (command) {
  case 'task-factory':
    await runTaskFactory(values)
    break
  default:
    console.error(`Unknown command: ${command}`)
    printHelp()
    process.exit(1)
}

async function runTaskFactory(opts: Record<string, string | boolean | string[] | undefined>): Promise<void> {
  const { repo, commit, output, count, provider } = opts

  if (typeof repo !== 'string' || typeof commit !== 'string' || typeof output !== 'string') {
    console.error('Error: --repo, --commit, and --output are required for task-factory')
    process.exit(1)
  }

  const taskCount = parseInt(typeof count === 'string' ? count : '5', 10)
  if (isNaN(taskCount) || taskCount < 1) {
    console.error('Error: --count must be a positive integer')
    process.exit(1)
  }

  // Dynamic import to keep startup fast
  const { TaskFactory } = await import('@ownward/task-factory')

  const factory = new TaskFactory()
  const result = await factory.run({
    repositoryPath: repo,
    baseCommit: commit,
    sourceRepo: extractRepoId(repo),
    taskCount,
    outputDir: output,
    providerId: typeof provider === 'string' ? provider : 'anthropic',
  })

  console.log(JSON.stringify(result, null, 2))
}

function extractRepoId(repoPath: string): string {
  // Best-effort extraction â€” overridden by --source-repo flag when implemented
  const parts = repoPath.replace(/\\/g, '/').split('/')
  return `${parts.at(-2) ?? 'unknown'}/${parts.at(-1) ?? 'unknown'}`
}

function printHelp(): void {
  console.log(`
Ownward CLI â€” Voice-first AI technical partner

COMMANDS
  task-factory    Run the Coding Task Factory pipeline

task-factory OPTIONS
  --repo <path>      Absolute path to the local repository clone
  --commit <sha>     Full 40-character baseline commit SHA
  --output <dir>     Directory to write Harbor task packages
  --count <n>        Number of tasks to generate (default: 5)
  --provider <id>    Intelligence provider to use (default: anthropic)

ENVIRONMENT VARIABLES
  ANTHROPIC_API_KEY   Anthropic API key
  GEMINI_API_KEY      Google Gemini API key
  OPENAI_API_KEY      OpenAI API key

HARBOR REQUIREMENT
  pip install "harbor==0.25.*"
  Docker must be running.

EXAMPLE
  ownward task-factory \\
    --repo /path/to/zod \\
    --commit abc123...  \\
    --output ./tasks
`)
}
