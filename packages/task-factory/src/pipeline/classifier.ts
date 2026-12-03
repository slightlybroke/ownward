import type { HarborValidationResult } from '@ownward/harbor'

export type TaskFailureCategory =
  | 'lint_failure'
  | 'nop_unexpected_pass'
  | 'verifier_defect'
  | 'patch_apply_failed'
  | 'build_failure'
  | 'baseline_regression'
  | 'oracle_test_failure'
  | 'timeout'
  | 'infrastructure_failure'

export interface ClassifiedTaskFailure {
  readonly category: TaskFailureCategory
  readonly repairable: boolean
  readonly recommendedTarget: 'solution' | 'tests' | 'instruction' | 'both' | 'abort'
  readonly summary: string
  readonly excerpt: string
}

/**
 * Classifies Harbor lint, nop, and oracle outcomes so bounded repair focuses
 * strictly on actionable root causes instead of blind retries.
 */
export function classifyHarborValidationFailure(params: {
  readonly lintError?: string
  readonly nopResult?: HarborValidationResult
  readonly oracleResult?: HarborValidationResult
}): ClassifiedTaskFailure | null {
  if (params.lintError) {
    return {
      category: 'lint_failure',
      repairable: true,
      recommendedTarget: 'instruction',
      summary: `Harbor task package lint failed: ${params.lintError}`,
      excerpt: params.lintError.slice(0, 1_500),
    }
  }

  const nop = params.nopResult
  if (nop && !nop.passed) {
    const out = `${nop.exceptionMessage ?? ''}\n${nop.verifierStdout ?? ''}\n${nop.stderr}`.trim()
    if (nop.status === 'timeout') {
      return {
        category: 'timeout',
        repairable: false,
        recommendedTarget: 'abort',
        summary: 'Baseline nop check timed out.',
        excerpt: out.slice(0, 1_500),
      }
    }
    if (nop.status === 'infrastructure_failure') {
      return {
        category: 'infrastructure_failure',
        repairable: false,
        recommendedTarget: 'abort',
        summary: 'Harbor/Docker infrastructure failure during nop check.',
        excerpt: out.slice(0, 1_500),
      }
    }
    if ((nop.reward ?? 0) > 0) {
      return {
        category: 'nop_unexpected_pass',
        repairable: true,
        recommendedTarget: 'tests',
        summary: `Baseline nop run achieved non-zero reward (${nop.reward}); feature tests must fail cleanly on baseline.`,
        excerpt: out.slice(-1_500),
      }
    }
    return {
      category: 'baseline_regression',
      repairable: true,
      recommendedTarget: 'tests',
      summary: `Baseline nop check failed with status "${nop.status}" (expected reward 0.0).`,
      excerpt: out.slice(-1_500),
    }
  }

  const oracle = params.oracleResult
  if (oracle && !oracle.passed) {
    const out = `${oracle.exceptionMessage ?? ''}\n${oracle.verifierStdout ?? ''}\n${oracle.stderr}`.trim()
    if (oracle.status === 'timeout') {
      return {
        category: 'timeout',
        repairable: false,
        recommendedTarget: 'abort',
        summary: 'Oracle run timed out.',
        excerpt: out.slice(-1_500),
      }
    }
    if (oracle.status === 'infrastructure_failure') {
      return {
        category: 'infrastructure_failure',
        repairable: false,
        recommendedTarget: 'abort',
        summary: 'Harbor/Docker infrastructure failure during oracle check.',
        excerpt: out.slice(-1_500),
      }
    }
    if (/git apply|patch does not apply|error: corrupt patch/i.test(out)) {
      return {
        category: 'patch_apply_failed',
        repairable: true,
        recommendedTarget: 'solution',
        summary: 'solution.patch failed to apply cleanly to the pinned baseline commit.',
        excerpt: out.slice(-1_800),
      }
    }
    if (oracle.status === 'build_failure' || /Build failed|error TS\d+/i.test(out)) {
      return {
        category: 'build_failure',
        repairable: true,
        recommendedTarget: 'solution',
        summary: 'Repository build failed after applying reference solution.',
        excerpt: out.slice(-1_800),
      }
    }
    if (/regOk=false/i.test(out)) {
      return {
        category: 'baseline_regression',
        repairable: true,
        recommendedTarget: 'solution',
        summary: 'Reference solution broke existing pass_to_pass regression tests.',
        excerpt: out.slice(-1_800),
      }
    }
    if (
      /\[feature failures\]/i.test(out) &&
      (/__vite_ssr_import_\d+__\.(?:number|string|boolean|bigint|array|object|z)\s+is not a function/i.test(
        out,
      ) ||
        /Property '(?:number|string|boolean|bigint|array|object)' does not exist on type/i.test(out) ||
        /Cannot find module|does not provide an export named/i.test(out))
    ) {
      return {
        category: 'verifier_defect',
        repairable: true,
        recommendedTarget: 'tests',
        summary:
          'Generated feature test imports invalid baseline APIs/entrypoints; verifier must be regenerated.',
        excerpt: out.slice(-1_800),
      }
    }
    return {
      category: 'oracle_test_failure',
      repairable: true,
      recommendedTarget: 'both',
      summary: `Oracle validation yielded status "${oracle.status}" with reward ${oracle.reward ?? 'null'}.`,
      excerpt: out.slice(-1_800),
    }
  }

  return null
}
