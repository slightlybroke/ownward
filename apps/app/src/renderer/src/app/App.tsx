import { useEffect, useState, type ReactElement } from 'react'
import type { ProjectAssessmentReport, RendererProviderSummary } from '../../../shared/ipc/bridge'
import { Shell, type AppTab } from '../components/layout/Shell'
import { OnboardingPage } from '../pages/onboarding/OnboardingPage'
import { OverviewPage } from '../pages/project/OverviewPage'
import { UnderstandPage } from '../pages/project/UnderstandPage'
import { ImprovePage } from '../pages/project/ImprovePage'
import { VerifyPage } from '../pages/project/VerifyPage'
import { LaunchPage } from '../pages/project/LaunchPage'
import { SettingsConnectionsPage } from '../pages/project/SettingsConnectionsPage'

export function App(): ReactElement {
  const [activeTab, setActiveTab] = useState<AppTab>('overview')
  const [providerSummary, setProviderSummary] = useState<RendererProviderSummary | null>(null)
  const [assessmentReport, setAssessmentReport] = useState<ProjectAssessmentReport | null>(null)

  useEffect(() => {
    void window.ownward?.providers
      .getSummary('gemini')
      .then(setProviderSummary)
      .catch(() => undefined)
  }, [])

  return (
    <Shell
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      providerConnected={Boolean(providerSummary?.credential.configured)}
      {...(assessmentReport?.projectName !== undefined
        ? { projectName: assessmentReport.projectName }
        : {})}
    >
      {activeTab === 'overview' && (
        <OverviewPage
          report={assessmentReport}
          onGoToProjects={() => setActiveTab('projects')}
          onGoToUnderstand={() => setActiveTab('understand')}
          onGoToImprove={() => setActiveTab('improve')}
          onGoToVerify={() => setActiveTab('verify')}
          onGoToLaunch={() => setActiveTab('launch')}
        />
      )}

      {activeTab === 'projects' && (
        <OnboardingPage
          onAssessmentComplete={(report) => {
            setAssessmentReport(report)
            setActiveTab('understand')
          }}
          onOpenSettings={() => setActiveTab('settings')}
        />
      )}

      {activeTab === 'understand' && (
        <UnderstandPage
          report={assessmentReport}
          onGoToOnboarding={() => setActiveTab('projects')}
          onGoToImprove={() => setActiveTab('improve')}
          onGoToVerify={() => setActiveTab('verify')}
        />
      )}

      {activeTab === 'improve' && (
        <ImprovePage
          report={assessmentReport}
          onGoToVerify={() => setActiveTab('verify')}
          onOpenSettings={() => setActiveTab('settings')}
        />
      )}

      {activeTab === 'verify' && <VerifyPage />}

      {activeTab === 'launch' && (
        <LaunchPage
          report={assessmentReport}
          onGoToOnboarding={() => setActiveTab('projects')}
        />
      )}

      {activeTab === 'settings' && (
        <SettingsConnectionsPage
          providerSummary={providerSummary}
          onProviderUpdated={setProviderSummary}
        />
      )}
    </Shell>
  )
}
