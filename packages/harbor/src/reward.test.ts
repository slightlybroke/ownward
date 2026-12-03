import { describe, expect, it } from 'vitest'
import { computeHackathonReward } from './reward'

describe('computeHackathonReward', () => {
  it('returns 1.0 when all feature and regression tests pass', () => {
    expect(
      computeHackathonReward({
        featurePassed: 5,
        featureTotal: 5,
        regressionPassed: 10,
        regressionTotal: 10,
      }),
    ).toBe(1.0)
  })

  it('returns 0.0 when all feature tests fail and regressions pass (nop baseline)', () => {
    expect(
      computeHackathonReward({
        featurePassed: 0,
        featureTotal: 5,
        regressionPassed: 10,
        regressionTotal: 10,
      }),
    ).toBe(0.0)
  })

  it('returns 0.0 if any regression test fails even when all feature tests pass', () => {
    expect(
      computeHackathonReward({
        featurePassed: 5,
        featureTotal: 5,
        regressionPassed: 9,
        regressionTotal: 10,
      }),
    ).toBe(0.0)
  })

  it('returns partial share when some feature tests pass and all regressions pass', () => {
    expect(
      computeHackathonReward({
        featurePassed: 3,
        featureTotal: 5,
        regressionPassed: 10,
        regressionTotal: 10,
      }),
    ).toBeCloseTo(0.6)
  })

  it('returns null on environmental crash', () => {
    expect(
      computeHackathonReward({
        featurePassed: 5,
        featureTotal: 5,
        regressionPassed: 10,
        regressionTotal: 10,
        executionCrashed: true,
      }),
    ).toBeNull()
  })

  it('returns null for invalid test counts', () => {
    expect(
      computeHackathonReward({
        featurePassed: 0,
        featureTotal: 0,
        regressionPassed: 0,
        regressionTotal: 0,
      }),
    ).toBeNull()
    expect(
      computeHackathonReward({
        featurePassed: 6,
        featureTotal: 5,
        regressionPassed: 10,
        regressionTotal: 10,
      }),
    ).toBeNull()
  })
})
