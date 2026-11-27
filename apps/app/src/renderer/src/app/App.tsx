import type { ReactElement } from 'react'
import { Shell } from '../components/layout/Shell'
import { OnboardingPage } from '../pages/onboarding/OnboardingPage'

/**
 * Root application component.
 *
 * Routing will be introduced as navigation destinations are established.
 * The initial render shows the onboarding shell to demonstrate the brand
 * and application structure.
 */
export function App(): ReactElement {
  return (
    <Shell>
      <OnboardingPage />
    </Shell>
  )
}
