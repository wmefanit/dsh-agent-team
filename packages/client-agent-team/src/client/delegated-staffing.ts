import { useSyncExternalStore } from 'react'
import type { SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-api-remotes/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import {
  DELEGATED_STAFFING_FIELD,
  DEFAULT_HIRE_MODEL_DEFAULT,
  DEFAULT_HIRE_MODEL_FIELD,
  delegatedActionsFor,
  delegatedStaffingFrom,
  defaultHireModelFrom,
  parseModelRouteString,
  sanitizeDelegatedStaffing,
  type DelegatedStaffingAction,
  type DelegatedStaffingGrant,
} from '@contexera/dsh-agent-team/delegated-staffing'

export interface SettingsDescribeLike {
  describe(): Promise<RemoteResult<SettingsDescribeValue>>
  mutate(namespace: string, ops: readonly SettingsPathOpView[], expectedRevision: number | undefined): Promise<RemoteResult<SettingsNamespaceView>>
}

export interface DelegatedStaffingRowDraft {
  readonly id: string
  readonly memberId: string
  readonly workspaceIdsText: string
  readonly actions: readonly DelegatedStaffingAction[]
}

export interface DelegatedStaffingState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error'
  readonly error?: string | undefined
  readonly writable: boolean
  readonly saving: boolean
  readonly saveNotice?: { readonly kind: 'saved' | 'error'; readonly message?: string | undefined } | undefined
  readonly revision?: number | undefined
  readonly defaultHireModel: string
  readonly rows: readonly DelegatedStaffingRowDraft[]
  readonly committedDefaultHireModel: string
  readonly committedRows: readonly DelegatedStaffingGrant[]
  readonly dirty: boolean
  readonly invalid?: string | undefined
}

export interface DelegatedStaffingFace {
  getSnapshot(): DelegatedStaffingState
  subscribe(listener: () => void): () => void
  load(): void
  setDefaultHireModel(value: string): void
  addRow(): void
  removeRow(id: string): void
  updateRow(id: string, patch: { memberId?: string; workspaceIdsText?: string }): void
  toggleAction(id: string, action: DelegatedStaffingAction): void
  actionsForMemberWorkspace(memberId: string, workspaceId: string): readonly DelegatedStaffingAction[]
  saveDefaultHireModel(): Promise<void>
  saveMemberWorkspaceActions(memberId: string, workspaceId: string, actions: readonly DelegatedStaffingAction[]): Promise<{ ok: boolean; error?: string }>
  discard(): void
  save(): Promise<void>
}

const recordOf = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined

let nextRowId = 1
const makeRowId = (): string => `staffing-row-${nextRowId++}`

function toDraftRows(grants: readonly DelegatedStaffingGrant[]): DelegatedStaffingRowDraft[] {
  return grants.map(g => ({
    id: makeRowId(),
    memberId: g.memberId,
    workspaceIdsText: g.workspaceIds.join(', '),
    actions: [...g.actions],
  }))
}

function parseDraftRows(rows: readonly DelegatedStaffingRowDraft[]): { readonly grants?: readonly DelegatedStaffingGrant[]; readonly error?: string } {
  const raw: DelegatedStaffingGrant[] = []
  for (const row of rows) {
    const memberId = row.memberId.trim()
    const workspaceIds = row.workspaceIdsText.split(/[,\s]+/).map(s => s.trim()).filter(Boolean)
    if (memberId.length === 0) return { error: '每行必须填写员工 memberId' }
    if (workspaceIds.length === 0) return { error: `员工 ${memberId} 至少需要填一个授权工作区 ID` }
    if (row.actions.length === 0) return { error: `员工 ${memberId} 至少需要勾选一项权限` }
    raw.push({ memberId, workspaceIds, actions: row.actions })
  }
  try {
    return { grants: sanitizeDelegatedStaffing(raw) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export class DelegatedStaffingController implements DelegatedStaffingFace {
  private readonly listeners = new Set<() => void>()
  private state: DelegatedStaffingState = {
    status: 'idle',
    writable: false,
    saving: false,
    defaultHireModel: DEFAULT_HIRE_MODEL_DEFAULT,
    rows: [],
    committedDefaultHireModel: DEFAULT_HIRE_MODEL_DEFAULT,
    committedRows: [],
    dirty: false,
  }

  constructor(private readonly deps: { readonly namespace: string; readonly settings: SettingsDescribeLike }) {}

  getSnapshot = (): DelegatedStaffingState => this.state

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private setState(next: DelegatedStaffingState): void {
    this.state = next
    for (const listener of this.listeners) listener()
  }

  private validate(defaultHireModel: string, rows: readonly DelegatedStaffingRowDraft[]): string | undefined {
    if (parseModelRouteString(defaultHireModel) === undefined) {
      return '默认模型格式应为 provider/model（例如 my/pi_7）'
    }
    const parsed = parseDraftRows(rows)
    return parsed.error
  }

  load = (): void => {
    if (this.state.status === 'loading') return
    this.setState({ ...this.state, status: 'loading', error: undefined })
    void this.deps.settings.describe().then(response => {
      if (!response.ok) {
        this.setState({ ...this.state, status: 'error', error: response.error.message })
        return
      }
      const view = response.value.namespaces.find(item => item.ns === this.deps.namespace)
      const value = recordOf(view?.value)
      const grants = delegatedStaffingFrom(value?.[DELEGATED_STAFFING_FIELD]) ?? []
      const model = defaultHireModelFrom(value?.[DEFAULT_HIRE_MODEL_FIELD]) ?? DEFAULT_HIRE_MODEL_DEFAULT
      this.setState({
        status: 'ready',
        writable: response.value.writable !== false,
        saving: false,
        revision: view?.revision,
        defaultHireModel: model,
        rows: toDraftRows(grants),
        committedDefaultHireModel: model,
        committedRows: grants,
        dirty: false,
        invalid: undefined,
      })
    }).catch((error: unknown) => {
      this.setState({
        ...this.state,
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    })
  }

  setDefaultHireModel = (value: string): void => {
    this.setState({
      ...this.state,
      defaultHireModel: value,
      dirty: true,
      saveNotice: undefined,
      invalid: this.validate(value, this.state.rows),
    })
  }

  addRow = (): void => {
    const rows = [...this.state.rows, { id: makeRowId(), memberId: '', workspaceIdsText: '', actions: ['create_member', 'join_workspace'] as const }]
    this.setState({ ...this.state, rows, dirty: true, saveNotice: undefined, invalid: this.validate(this.state.defaultHireModel, rows) })
  }

  removeRow = (id: string): void => {
    const rows = this.state.rows.filter(r => r.id !== id)
    this.setState({ ...this.state, rows, dirty: true, saveNotice: undefined, invalid: this.validate(this.state.defaultHireModel, rows) })
  }

  updateRow = (id: string, patch: { memberId?: string; workspaceIdsText?: string }): void => {
    const rows = this.state.rows.map(r => r.id === id ? { ...r, ...patch } : r)
    this.setState({ ...this.state, rows, dirty: true, saveNotice: undefined, invalid: this.validate(this.state.defaultHireModel, rows) })
  }

  toggleAction = (id: string, action: DelegatedStaffingAction): void => {
    const rows = this.state.rows.map(r => {
      if (r.id !== id) return r
      const actions = r.actions.includes(action) ? r.actions.filter(a => a !== action) : [...r.actions, action]
      return { ...r, actions }
    })
    this.setState({ ...this.state, rows, dirty: true, saveNotice: undefined, invalid: this.validate(this.state.defaultHireModel, rows) })
  }

  discard = (): void => {
    this.setState({
      ...this.state,
      defaultHireModel: this.state.committedDefaultHireModel,
      rows: toDraftRows(this.state.committedRows),
      dirty: false,
      saveNotice: undefined,
      invalid: undefined,
    })
  }

  actionsForMemberWorkspace = (memberId: string, workspaceId: string): readonly DelegatedStaffingAction[] =>
    delegatedActionsFor(this.state.committedRows, memberId, workspaceId)

  saveDefaultHireModel = async (): Promise<void> => {
    if (!this.state.writable || this.state.saving) return
    if (parseModelRouteString(this.state.defaultHireModel) === undefined) {
      this.setState({ ...this.state, invalid: '默认模型格式应为 provider/model（例如 my/pi_7）' })
      return
    }
    const model = this.state.defaultHireModel.trim()
    this.setState({ ...this.state, saving: true, saveNotice: undefined })
    try {
      const response = await this.deps.settings.mutate(
        this.deps.namespace,
        [{ op: 'set', path: [DEFAULT_HIRE_MODEL_FIELD], value: model }],
        this.state.revision,
      )
      if (!response.ok) {
        this.setState({ ...this.state, saving: false, saveNotice: { kind: 'error', message: response.error.message } })
        return
      }
      this.setState({
        ...this.state,
        saving: false,
        revision: response.value.revision ?? this.state.revision,
        defaultHireModel: model,
        committedDefaultHireModel: model,
        dirty: false,
        invalid: undefined,
        saveNotice: { kind: 'saved' },
      })
    } catch (error) {
      this.setState({ ...this.state, saving: false, saveNotice: { kind: 'error', message: error instanceof Error ? error.message : String(error) } })
    }
  }

  saveMemberWorkspaceActions = async (
    memberId: string,
    workspaceId: string,
    actions: readonly DelegatedStaffingAction[],
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!this.state.writable) return { ok: false, error: '当前会话无权修改委派招人权限' }
    if (this.state.saving) return { ok: false, error: '正在保存，请稍后重试' }
    const targetMember = memberId.trim()
    const targetWorkspace = workspaceId.trim()
    if (targetMember.length === 0 || targetWorkspace.length === 0) {
      return { ok: false, error: '缺少员工或工作区信息' }
    }
    const nextGrants: DelegatedStaffingGrant[] = []
    for (const grant of this.state.committedRows) {
      if (grant.memberId !== targetMember) {
        nextGrants.push(grant)
        continue
      }
      const otherWorkspaces = grant.workspaceIds.filter(ws => ws !== targetWorkspace)
      if (otherWorkspaces.length > 0) {
        nextGrants.push({ memberId: grant.memberId, workspaceIds: otherWorkspaces, actions: [...grant.actions] })
      }
    }
    if (actions.length > 0) {
      nextGrants.push({ memberId: targetMember, workspaceIds: [targetWorkspace], actions: [...actions] })
    }
    let sanitized: readonly DelegatedStaffingGrant[]
    try {
      sanitized = sanitizeDelegatedStaffing(nextGrants)
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    this.setState({ ...this.state, saving: true, saveNotice: undefined })
    try {
      const response = await this.deps.settings.mutate(
        this.deps.namespace,
        [{ op: 'set', path: [DELEGATED_STAFFING_FIELD], value: sanitized.map(g => ({ memberId: g.memberId, workspaceIds: [...g.workspaceIds], actions: [...g.actions] })) }],
        this.state.revision,
      )
      if (!response.ok) {
        this.setState({ ...this.state, saving: false, saveNotice: { kind: 'error', message: response.error.message } })
        return { ok: false, error: response.error.message }
      }
      this.setState({
        ...this.state,
        saving: false,
        revision: response.value.revision ?? this.state.revision,
        committedRows: sanitized,
        rows: toDraftRows(sanitized),
        dirty: false,
        invalid: undefined,
        saveNotice: { kind: 'saved' },
      })
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.setState({ ...this.state, saving: false, saveNotice: { kind: 'error', message } })
      return { ok: false, error: message }
    }
  }

  save = async (): Promise<void> => {
    if (!this.state.writable || this.state.saving) return
    const invalid = this.validate(this.state.defaultHireModel, this.state.rows)
    if (invalid !== undefined) {
      this.setState({ ...this.state, invalid })
      return
    }
    const parsed = parseDraftRows(this.state.rows)
    if (parsed.grants === undefined) {
      this.setState({ ...this.state, invalid: parsed.error })
      return
    }
    const model = this.state.defaultHireModel.trim()
    this.setState({ ...this.state, saving: true, saveNotice: undefined })
    try {
      const response = await this.deps.settings.mutate(
        this.deps.namespace,
        [
          { op: 'set', path: [DEFAULT_HIRE_MODEL_FIELD], value: model },
          { op: 'set', path: [DELEGATED_STAFFING_FIELD], value: parsed.grants.map(g => ({ memberId: g.memberId, workspaceIds: [...g.workspaceIds], actions: [...g.actions] })) },
        ],
        this.state.revision,
      )
      if (!response.ok) {
        this.setState({ ...this.state, saving: false, saveNotice: { kind: 'error', message: response.error.message } })
        return
      }
      this.setState({
        ...this.state,
        saving: false,
        revision: response.value.revision ?? this.state.revision,
        defaultHireModel: model,
        committedDefaultHireModel: model,
        committedRows: parsed.grants,
        rows: toDraftRows(parsed.grants),
        dirty: false,
        invalid: undefined,
        saveNotice: { kind: 'saved' },
      })
    } catch (error) {
      this.setState({ ...this.state, saving: false, saveNotice: { kind: 'error', message: error instanceof Error ? error.message : String(error) } })
    }
  }
}

export function useDelegatedStaffing(face: DelegatedStaffingFace): DelegatedStaffingState {
  return useSyncExternalStore(face.subscribe, face.getSnapshot, face.getSnapshot)
}
