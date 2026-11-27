import type { HarborTaskToml } from './types'

/**
 * Minimal TOML serializer for HarborTaskToml.
 *
 * We serialize manually to avoid a runtime dependency on a TOML library
 * and to have complete control over the output format for Harbor compatibility.
 *
 * Only the fields defined in HarborTaskToml are supported.
 */
export function serializeToml(toml: HarborTaskToml): string {
  const lines: string[] = []

  lines.push(`schema_version = "${toml.schema_version}"`)
  lines.push(`source_repo = "${toml.source_repo}"`)
  lines.push(`base_commit = "${toml.base_commit}"`)
  lines.push('')

  lines.push('[task]')
  lines.push(`name = "${toml.task.name}"`)
  const authors = toml.task.authors
    .map((a) => `{ name = "${a.name}", email = "${a.email}" }`)
    .join(', ')
  lines.push(`authors = [${authors}]`)
  lines.push('')

  lines.push('[metadata]')
  lines.push(`description = "${escapeTomlString(toml.metadata.description)}"`)
  lines.push(`difficulty_explanation = "${escapeTomlString(toml.metadata.difficulty_explanation)}"`)
  lines.push(`category = "${toml.metadata.category}"`)
  const tags = toml.metadata.tags.map((t) => `"${t}"`).join(', ')
  lines.push(`tags = [${tags}]`)
  lines.push('')

  lines.push('[environment]')
  lines.push(`network_mode = "${toml.environment.network_mode}"`)
  lines.push(`cpus = ${toml.environment.cpus}`)
  lines.push(`memory_mb = ${toml.environment.memory_mb}`)
  if (toml.environment.storage_mb !== undefined) {
    lines.push(`storage_mb = ${toml.environment.storage_mb}`)
  }
  lines.push('')

  lines.push('[agent]')
  lines.push(`timeout_sec = ${toml.agent.timeout_sec}`)
  lines.push('')

  lines.push('[verifier]')
  lines.push(`timeout_sec = ${toml.verifier.timeout_sec}`)
  lines.push('')

  if (toml.solution?.env && Object.keys(toml.solution.env).length > 0) {
    lines.push('[solution.env]')
    for (const [key, value] of Object.entries(toml.solution.env)) {
      lines.push(`${key} = "${value}"`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

function escapeTomlString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}
