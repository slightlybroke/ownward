import type { HarborTaskToml } from './types'

/**
 * Serializer for Harbor 0.25.x task.toml.
 *
 * Emits only fields recognized by `harbor.models.task.config.TaskConfig`
 * (and places `base_commit`, `source_repo`, and `license` inside `[metadata]`,
 * which is typed as `dict[str, Any]` in Harbor 0.25.0).
 */
export function serializeToml(toml: HarborTaskToml): string {
  const lines: string[] = []

  lines.push(`schema_version = "${escapeTomlString(toml.schema_version)}"`)
  lines.push('')

  lines.push('[task]')
  lines.push(`name = "${escapeTomlString(toml.task.name)}"`)
  const authors = toml.task.authors
    .map((a) =>
      a.email !== undefined
        ? `{ name = "${escapeTomlString(a.name)}", email = "${escapeTomlString(a.email)}" }`
        : `{ name = "${escapeTomlString(a.name)}" }`,
    )
    .join(', ')
  lines.push(`authors = [${authors}]`)
  lines.push('')

  lines.push('[metadata]')
  lines.push(`description = "${escapeTomlString(toml.metadata.description)}"`)
  lines.push(
    `difficulty_explanation = "${escapeTomlString(toml.metadata.difficulty_explanation)}"`,
  )
  lines.push(`category = "${escapeTomlString(toml.metadata.category)}"`)
  const tags = toml.metadata.tags.map((t) => `"${escapeTomlString(t)}"`).join(', ')
  lines.push(`tags = [${tags}]`)
  lines.push(`source_repo = "${escapeTomlString(toml.metadata.source_repo)}"`)
  lines.push(`base_commit = "${escapeTomlString(toml.metadata.base_commit)}"`)
  lines.push(`license = "${escapeTomlString(toml.metadata.license)}"`)
  lines.push('')

  lines.push('[environment]')
  if (toml.environment.os !== undefined) {
    lines.push(`os = "${toml.environment.os}"`)
  }
  lines.push(`network_mode = "${toml.environment.network_mode}"`)
  if (toml.environment.allowed_hosts && toml.environment.allowed_hosts.length > 0) {
    const hosts = toml.environment.allowed_hosts.map((h) => `"${escapeTomlString(h)}"`).join(', ')
    lines.push(`allowed_hosts = [${hosts}]`)
  }
  lines.push(`cpus = ${toml.environment.cpus}`)
  lines.push(`memory_mb = ${toml.environment.memory_mb}`)
  if (toml.environment.storage_mb !== undefined) {
    lines.push(`storage_mb = ${toml.environment.storage_mb}`)
  }
  if (toml.environment.build_timeout_sec !== undefined) {
    lines.push(`build_timeout_sec = ${toml.environment.build_timeout_sec}`)
  }
  lines.push('')

  lines.push('[agent]')
  lines.push(`timeout_sec = ${toml.agent.timeout_sec}`)
  if (toml.agent.user !== undefined) {
    lines.push(`user = "${escapeTomlString(toml.agent.user)}"`)
  }
  lines.push('')

  lines.push('[verifier]')
  lines.push(`timeout_sec = ${toml.verifier.timeout_sec}`)
  if (toml.verifier.environment_mode !== undefined) {
    lines.push(`environment_mode = "${toml.verifier.environment_mode}"`)
  }
  if (toml.verifier.env && Object.keys(toml.verifier.env).length > 0) {
    lines.push('')
    lines.push('[verifier.env]')
    for (const [key, value] of Object.entries(toml.verifier.env)) {
      lines.push(`${key} = "${escapeTomlString(value)}"`)
    }
  }
  lines.push('')

  if (toml.solution?.env && Object.keys(toml.solution.env).length > 0) {
    lines.push('[solution.env]')
    for (const [key, value] of Object.entries(toml.solution.env)) {
      lines.push(`${key} = "${escapeTomlString(value)}"`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

function escapeTomlString(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}
