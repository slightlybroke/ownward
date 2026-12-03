/**
 * Hackathon-mandated reward calculation.
 *
 * Official specification rule:
 * "Reward values are computed as follows: if any regression test fails,
 * reward is 0.0; if all feature tests pass, reward is 1.0; otherwise,
 * reward reflects the share of passing feature tests. A null reward
 * indicates an environmental crash."
 */

export interface RewardInput {
  readonly featurePassed: number
  readonly featureTotal: number
  readonly regressionPassed: number
  readonly regressionTotal: number
  readonly executionCrashed?: boolean
}

export function computeHackathonReward(input: RewardInput): number | null {
  if (input.executionCrashed === true) {
    return null
  }

  const { featurePassed, featureTotal, regressionPassed, regressionTotal } = input

  if (
    !Number.isInteger(featurePassed) ||
    !Number.isInteger(featureTotal) ||
    !Number.isInteger(regressionPassed) ||
    !Number.isInteger(regressionTotal) ||
    featureTotal <= 0 ||
    regressionTotal < 0 ||
    featurePassed < 0 ||
    featurePassed > featureTotal ||
    regressionPassed < 0 ||
    regressionPassed > regressionTotal
  ) {
    return null
  }

  if (regressionPassed < regressionTotal) {
    return 0.0
  }

  if (featurePassed === featureTotal) {
    return 1.0
  }

  return featurePassed / featureTotal
}
