// @vitest-environment jsdom
/** The missing-report reminder master switch on the Team settings page. */

import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import { zh } from '../src/client/locales.ts'
import { MissingReportNudgeConfigController, missingReportNudgeConfigScope, type TeamConfigSection } from '../src/client/team-config.ts'
import { renderTeamSettingsSection } from './bench/client-fixtures.tsx'

function hostRow(enabled = true) {
  const form = stubConfigForm<TeamConfigSection>()
  form.publish({
    status: 'ready',
    writable: true,
    revision: 1,
    value: { missingReportNudge: { enabled } },
    base: {},
    user: {},
  })
  return form
}

function renderSection(row = hostRow()) {
  const missingReportNudgeConfig = new MissingReportNudgeConfigController(missingReportNudgeConfigScope(row.scope))
  return { ...renderTeamSettingsSection({ missingReportNudgeConfig }), row, missingReportNudgeConfig }
}

async function group() {
  const region = await screen.findByRole('region', { name: zh.missingReportNudgeTitle })
  const toggle = within(region).getByRole('button', { name: new RegExp(zh.missingReportNudgeTitle) })
  if (toggle.getAttribute('aria-expanded') === 'false') fireEvent.click(toggle)
  return within(region)
}

afterEach(cleanup)

describe('Team settings page: the missing-report reminder switch', () => {
  it('renders the default on state', async () => {
    renderSection()
    const region = await group()
    expect(region.getByRole('switch', { name: zh.missingReportNudgeEnabled }).getAttribute('aria-checked')).toBe('true')
  })

  it('stages the switch as its own leaf and saves false', async () => {
    const { row } = renderSection()
    const region = await group()
    fireEvent.click(region.getByRole('switch', { name: zh.missingReportNudgeEnabled }))
    fireEvent.click(region.getByRole('button', { name: zh.save }))
    await waitFor(() => {
      expect(row.mutate).toHaveBeenCalledWith(
        [{ op: 'set', path: ['missingReportNudge', 'enabled'], value: false }],
        1,
      )
    })
  })

  it('shows the off summary when disabled', async () => {
    renderSection(hostRow(false))
    const region = within(await screen.findByRole('region', { name: zh.missingReportNudgeTitle }))
    expect(region.getByText(zh.missingReportNudgeCollapsedOff)).not.toBeNull()
  })
})
