'use client'

import { Trash2 } from '@/lib/icons'
import { AgentCombobox } from '@/components/agent/AgentCombobox'
import { ConfirmDialog } from '@/components/dialogs/ConfirmDialog'
import { useSettingsSubPage } from '@/components/settings/settings-sub-page'
import { CoworkerNotificationSettings } from '@/components/notifications/settings/CoworkerNotificationSettings'
import { RUN_ALERT_ICONS } from '@/components/notifications/settings/run-alerts'
import { RunAlertEditor } from '@/components/notifications/settings/RunAlertEditor'
import { RunAlertsLoadError, RunAlertsRuleList, RunAlertsSkeleton } from '@/components/notifications/settings/RunAlertsRuleList'
import { Button } from '@/components/ui/button'
import { PanelSteps } from '@/components/ui/panel-steps'
import { useNotificationPrefs } from '@/hooks/useNotificationPrefs'
import { useAlertEstimate, useRunAlerts } from '@/hooks/useRunAlerts'
import { upsertAlert } from '@/lib/notifications/run-alerts'
import { useBoardStore } from '@/stores/board.store'
import { useNotificationsStore } from '@/stores/notifications.store'
import { useTranslations } from 'next-intl'
import { useEffect, useMemo, useState } from 'react'
import { FOREMAN_AGENT_ID, hasChiefOfStaff } from '@rerun/contracts'
import { useBrand } from '@/components/brand/BrandProvider'
import { useForemanName } from '@/hooks/useForemanName'

// What reaches this person in the workspace, coworker by coworker.
export function CoworkerNotificationsPage() {
    const t = useTranslations('dialogs.notifications')
    const targetAgentId = useNotificationsStore(s => s.targetAgentId)
    const agents = useBoardStore(s => s.agents)
    const { prefs, update, setCoworkerRule } = useNotificationPrefs()
    // The Chief of Staff's rules are kept under the name the apps call it by, beside the board's coworkers.
    const foremanName = useTranslations('workspaceView.foreman')('name', useForemanName())
    const chiefOfStaff = hasChiefOfStaff(useBrand())
    const coworkers = useMemo(() => [...(chiefOfStaff ? [{ id: FOREMAN_AGENT_ID, name: foremanName }] : []), ...agents.map(agent => ({ id: agent.id, name: agent.name }))], [agents, foremanName, chiefOfStaff])

    return (
        <div className="px-4 py-5">
            <CoworkerNotificationSettings
                prefs={prefs}
                coworkers={coworkers}
                onUpdate={update}
                onSetCoworkerRule={setCoworkerRule}
                pinnedCoworkerId={targetAgentId}
                renderPicker={({ exclude, onPick }) => <AgentCombobox value={undefined} onChange={onPick} exclude={exclude} placeholder={t('pickCoworker')} className="w-full" />}
            />
        </div>
    )
}

// The alerts on runs: the list, then one alert as a step the header goes back from.
export function RunAlertsPage() {
    const ta = useTranslations('notifications.settings.alerts')
    const agents = useBoardStore(s => s.agents)
    const runAlerts = useRunAlerts()
    // An alert that went off lands on its rule once: going back to the list stays there.
    const [editingId, setEditingId] = useState<string | null>(() => useNotificationsStore.getState().alertId)
    useEffect(() => {
        useNotificationsStore.setState({ alertId: null })
    }, [])

    // The Chief of Staff's conversations are each member's own: an alert counts the board's coworkers.
    const alertCoworkers = useMemo(() => agents.map(agent => ({ id: agent.id, name: agent.name })), [agents])
    const alerts = runAlerts.alerts
    const editing = alerts?.find(alert => alert.id === editingId)
    const estimate = useAlertEstimate(editing)

    useSettingsSubPage(
        editing
            ? {
                  key: `alert-${editing.id}`,
                  icon: RUN_ALERT_ICONS[editing.kind],
                  title: ta(`kinds.${editing.kind}.label`),
                  description: ta('editor.description'),
                  onBack: () => setEditingId(null),
                  backLabel: ta('editor.back'),
                  actions: (
                      <ConfirmDialog
                          title={ta('editor.confirmTitle')}
                          description={ta('editor.confirmDescription')}
                          confirmLabel={ta('editor.delete')}
                          onConfirm={() => {
                              runAlerts.update((alerts ?? []).filter(alert => alert.id !== editing.id))
                              setEditingId(null)
                          }}
                      >
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={ta('editor.delete')} className="text-muted-foreground hover:text-destructive">
                              <Trash2 />
                          </Button>
                      </ConfirmDialog>
                  ),
              }
            : null
    )

    return (
        <PanelSteps stepKey={editing ? 'alert' : 'list'} depth={editing ? 1 : 0}>
            <div className="px-4 py-5">
                {editing && <RunAlertEditor alert={editing} coworkers={alertCoworkers} estimate={estimate} onChange={next => runAlerts.update(upsertAlert(alerts ?? [], next))} />}
                {!editing && alerts && <RunAlertsRuleList alerts={alerts} coworkers={alertCoworkers} onChange={runAlerts.update} onEdit={setEditingId} fired={runAlerts.fired} />}
                {!alerts && (runAlerts.loadFailed ? <RunAlertsLoadError onRetry={runAlerts.retry} /> : <RunAlertsSkeleton />)}
            </div>
        </PanelSteps>
    )
}
