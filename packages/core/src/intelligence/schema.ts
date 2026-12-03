import * as z from 'zod'
import { NormalizedProviderError, type StructuredSchemaSpec } from './types'

const CONSTRAINED_DECODING_STRIPPED_KEYS = new Set([
  '$schema',
  'pattern',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minProperties',
  'maxProperties',
  'uniqueItems',
  'contains',
  'minContains',
  'maxContains',
])

/**
 * Strips heavy regex/length/cardinality keywords from the wire JSON Schema sent to
 * providers (preventing finite-state grammar explosion in constrained decoding)
 * while preserving full type, enum, required, and property structure.
 * Full regex/length/range bounds remain strictly enforced caller-side by Zod.
 */
function sanitizeSchemaForProvider(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeSchemaForProvider(item))
  }
  if (typeof node !== 'object' || node === null) {
    return node
  }
  const record = node as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(record)) {
    if (CONSTRAINED_DECODING_STRIPPED_KEYS.has(key)) continue
    out[key] = sanitizeSchemaForProvider(val)
  }
  return out
}

/**
 * Creates a provider-agnostic structured schema spec backed by Zod validation.
 * The simplified JSON Schema guides constrained decoding; Zod enforces semantic,
 * regex, length, and cardinality bounds caller-side.
 */
export function createStructuredSpec<T>(
  name: string,
  schema: z.ZodType<T>,
): StructuredSchemaSpec<T> {
  const rawJsonSchema = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    unrepresentable: 'any',
  }) as Record<string, unknown>

  return {
    name,
    jsonSchema: sanitizeSchemaForProvider(rawJsonSchema) as Record<string, unknown>,
    validate: (value: unknown) => schema.parse(value),
  }
}

/**
 * Parses raw text from a model and runs independent caller-side schema validation.
 * Rejects truncated, empty, malformed JSON, or schema-nonconforming outputs.
 */
export function parseAndValidateStructuredOutput<T>(
  rawText: string,
  spec: StructuredSchemaSpec<T>,
  providerId: string,
): T {
  const trimmed = rawText.trim()
  if (!trimmed) {
    throw new NormalizedProviderError({
      code: 'invalid_structured_output',
      providerId,
      retryable: true,
      message: `Structured response for "${spec.name}" was empty.`,
    })
  }

  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(trimmed)
  } catch (err) {
    throw new NormalizedProviderError({
      code: 'invalid_structured_output',
      providerId,
      retryable: true,
      cause: err,
      message: `Structured response for "${spec.name}" was not valid JSON.`,
    })
  }

  if (!spec.validate) {
    return parsedJson as T
  }

  try {
    return spec.validate(parsedJson)
  } catch (err) {
    const details = err instanceof Error ? err.message : String(err)
    throw new NormalizedProviderError({
      code: 'invalid_structured_output',
      providerId,
      retryable: true,
      cause: err,
      message: `Structured response for "${spec.name}" failed schema validation: ${details}`,
    })
  }
}
