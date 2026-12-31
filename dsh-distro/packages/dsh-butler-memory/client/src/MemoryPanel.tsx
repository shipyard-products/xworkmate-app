/**
 * 分层记忆面板 — ported semantics of the ai-butler-framework Web memory
 * dialog (web/index.html `memoryDialog` / app.js render helpers), re-rendered
 * as a DSH client overlay. Data comes from the loopback panel API through the
 * package-private /butler-memory RPC channel; the agent-facing MCP tools stay
 * separate.
 *
 * Features: memory list with include-archived toggle, per-memory detail with
 * the immutable revision timeline, and pending candidates with accept/reject.
 */
import { createElement, useEffect, useMemo, useState } from 'react'
import { hostCall } from './hostClient'

const KIND_LABELS_ZH: Record<string, string> = {
  fact: '事实',
  preference: '偏好',
  project: '项目',
  routine: '日常',
  episode: '情景',
  other: '其他',
}

const KIND_LABELS_EN: Record<string, string> = {
  fact: 'Fact',
  preference: 'Preference',
  project: 'Project',
  routine: 'Routine',
  episode: 'Episode',
  other: 'Other',
}

const SENSITIVITY_LABELS_ZH: Record<string, string> = {
  public: '公开',
  internal: '内部',
  private: '私密',
  secret: '机密',
}

const SENSITIVITY_LABELS_EN: Record<string, string> = {
  public: 'Public',
  internal: 'Internal',
  private: 'Private',
  secret: 'Secret',
}

interface MemoryRecord {
  memory_id: string
  kind: string
  sensitivity: string
  status: string
  summary: string | null
  content: string
  revision: number
  created_at: string
  updated_at: string
}

interface RevisionRecord {
  revision: number
  reason: string
  actor_device_id: string | null
  created_at: string
}

interface CandidateRecord {
  candidate_id: string
  kind: string
  status: string
  content: string
  summary: string | null
  policy_reason: string
}

function badge(label: string, tone: string) {
  return createElement('span', { className: `bm-badge bm-badge--${tone}` }, label)
}

function shortId(value: string) {
  return value.slice(0, 8)
}

function MemoryRow({
  memory,
  onOpen,
  isZh,
}: {
  memory: MemoryRecord
  onOpen: () => void
  isZh: boolean
}) {
  const kindLabels = isZh ? KIND_LABELS_ZH : KIND_LABELS_EN
  const sensitivityLabels = isZh ? SENSITIVITY_LABELS_ZH : SENSITIVITY_LABELS_EN
  return createElement(
    'div',
    { className: 'bm-item' },
    createElement(
      'button',
      { type: 'button', className: 'bm-item__main', onClick: onOpen },
      createElement(
        'div',
        { className: 'bm-item__title' },
        memory.summary ?? memory.content.slice(0, 80),
        badge(kindLabels[memory.kind] ?? memory.kind, 'kind'),
        badge(sensitivityLabels[memory.sensitivity] ?? memory.sensitivity, 'sensitivity'),
        memory.status === 'archived' ? badge(isZh ? '已归档' : 'Archived', 'archived') : null,
      ),
      createElement(
        'div',
        { className: 'bm-item__meta' },
        `#${memory.memory_id.slice(0, 8)} · revision ${memory.revision} · ${isZh ? '更新 ' : 'Updated '}${memory.updated_at.slice(0, 16).replace('T', ' ')}`,
      ),
    ),
  )
}

function CandidateRow({
  candidate,
  onDecision,
  isZh,
}: {
  candidate: CandidateRecord
  onDecision: (candidateId: string, accept: boolean) => void
  isZh: boolean
}) {
  const kindLabels = isZh ? KIND_LABELS_ZH : KIND_LABELS_EN
  return createElement(
    'div',
    { className: 'bm-item' },
    createElement(
      'div',
      { className: 'bm-item__title' },
      candidate.summary ?? candidate.content.slice(0, 80),
      badge(kindLabels[candidate.kind] ?? candidate.kind, 'kind'),
      badge(isZh ? '候选' : 'Candidate', 'candidate'),
    ),
    createElement('div', { className: 'bm-item__meta' }, candidate.policy_reason),
    createElement(
      'div',
      { className: 'bm-item__actions' },
      createElement(
        'button',
        {
          type: 'button',
          className: 'bm-action bm-action--accept',
          onClick: () => onDecision(candidate.candidate_id, true),
        },
        isZh ? '接受' : 'Accept',
      ),
      createElement(
        'button',
        {
          type: 'button',
          className: 'bm-action bm-action--reject',
          onClick: () => onDecision(candidate.candidate_id, false),
        },
        isZh ? '拒绝' : 'Reject',
      ),
    ),
  )
}

interface MemoryPanelProps {
  onClose: () => void
  isZh?: boolean
}

export function MemoryPanel({ onClose, isZh = true }: MemoryPanelProps) {
  const sensitivityLabels = isZh ? SENSITIVITY_LABELS_ZH : SENSITIVITY_LABELS_EN
  const [view, setView] = useState<'memories' | 'candidates'>('memories')
  const [memories, setMemories] = useState<MemoryRecord[]>([])
  const [candidates, setCandidates] = useState<CandidateRecord[]>([])
  const [includeArchived, setIncludeArchived] = useState(false)
  const [expanded, setExpanded] = useState<MemoryRecord | null>(null)
  const [revisions, setRevisions] = useState<RevisionRecord[] | null>(null)
  const [healthy, setHealthy] = useState<boolean | null>(null)
  const [showGuide, setShowGuide] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useMemo(
    () => () => {
      setError(null)
      Promise.all([
        hostCall('memory/health', {}).catch(() => ({ ok: false })),
        hostCall('memory/list', { limit: 50, include_archived: includeArchived }).catch(
          (cause) => {
            throw cause
          },
        ),
        hostCall('memory/candidates', { status: 'pending', limit: 50 }).catch(
          () => ({ candidates: [] }),
        ),
      ])
        .then(([healthResult, memoryResult, candidateResult]) => {
          setHealthy((healthResult as { ok: boolean }).ok)
          setMemories((memoryResult as { memories: MemoryRecord[] }).memories ?? [])
          setCandidates((candidateResult as { candidates: CandidateRecord[] }).candidates ?? [])
        })
        .catch((cause: unknown) => {
          setHealthy(false)
          setShowGuide(true)
          setError(cause instanceof Error ? cause.message : String(cause))
        })
    },
    [includeArchived],
  )

  useEffect(() => {
    load()
  }, [load])

  function openDetail(memory: MemoryRecord) {
    setExpanded(memory)
    setRevisions(null)
    hostCall('memory/revisions', { memoryId: memory.memory_id })
      .then((result) => {
        setRevisions((result as { revisions: RevisionRecord[] }).revisions ?? [])
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause))
      })
  }

  function decide(candidateId: string, accept: boolean) {
    const endpoint = accept ? 'memory/candidates/accept' : 'memory/candidates/reject'
    hostCall(endpoint, { candidateId })
      .then(() => load())
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause))
      })
  }

  return createElement(
    'div',
    { className: 'bm-overlay', role: 'dialog', 'aria-label': isZh ? '分层记忆' : 'Layered Memory' },
    createElement(
      'div',
      { className: 'bm-panel' },
      createElement(
        'div',
        { className: 'bm-panel__header' },
        createElement('h2', null, isZh ? '分层记忆' : 'Layered Memory'),
        createElement(
          'button',
          { type: 'button', className: 'bm-close', onClick: onClose, 'aria-label': isZh ? '关闭' : 'Close' },
          '×',
        ),
      ),
      createElement(
        'div',
        { className: 'bm-tabs' },
        createElement(
          'button',
          {
            type: 'button',
            className: view === 'memories' ? 'bm-tab bm-tab--active' : 'bm-tab',
            onClick: () => setView('memories'),
          },
          isZh ? '已保存记忆' : 'Saved Memories',
        ),
        createElement(
          'button',
          {
            type: 'button',
            className: view === 'candidates' ? 'bm-tab bm-tab--active' : 'bm-tab',
            onClick: () => setView('candidates'),
          },
          isZh ? `记忆候选 (${candidates.length})` : `Candidates (${candidates.length})`,
        ),
      ),
      createElement(
        'div',
        { className: 'bm-status-row' },
        healthy === null
          ? createElement('span', { className: 'bm-status bm-status--pending' }, isZh ? '检查服务…' : 'Checking service…')
          : healthy
            ? createElement(
                'span',
                { className: 'bm-status bm-status--ok' },
                isZh ? 'Butler 记忆服务在线' : 'Butler memory service online',
              )
            : createElement(
                'span',
                { className: 'bm-status bm-status--down' },
                isZh ? '记忆服务离线' : 'Memory service offline',
              ),
        healthy === false
          ? createElement(
              'button',
              {
                type: 'button',
                className: 'bm-action bm-action--guide',
                onClick: () => setShowGuide((value) => !value),
              },
              showGuide
                ? (isZh ? '收起安装指引' : 'Hide setup guide')
                : (isZh ? '查看安装指引' : 'Show setup guide'),
            )
          : null,
      ),
      showGuide && healthy === false
        ? createElement(
            'div',
            { className: 'bm-guide' },
            createElement('div', { className: 'bm-guide__step' }, isZh ? '1. 安装并配置 MCP 服务器：' : '1. Install the MCP server:'),
            createElement('code', { className: 'bm-guide__code' }, 'pip install butler-memory-mcp'),
            createElement('div', { className: 'bm-guide__step' }, isZh ? '2. 配置环境（三选一位置均可）：' : '2. Configure environment (choose one location):'),
            createElement(
              'code',
              { className: 'bm-guide__code' },
              isZh
                ? 'cp .env.example ~/.config/butler-memory-mcp/.env  # 填 DATABASE_URL / USER_ID / DEVICE_ID'
                : 'cp .env.example ~/.config/butler-memory-mcp/.env  # set DATABASE_URL / USER_ID / DEVICE_ID',
            ),
            createElement('div', { className: 'bm-guide__step' }, isZh ? '3. 注册桥设备（只需一次）：' : '3. Register the bridge device (once):'),
            createElement(
              'code',
              { className: 'bm-guide__code' },
              'ai-butler-admin add-device --user-id <USER_UUID> --device-name dsh-agent --device-kind agent --scope memory:read --scope memory:write',
            ),
            createElement('div', { className: 'bm-guide__step' }, isZh ? '4. 启动面板服务：' : '4. Start the panel service:'),
            createElement(
              'code',
              { className: 'bm-guide__code' },
              'ai-butler-memory-mcp --transport http',
            ),
            createElement(
              'div',
              { className: 'bm-guide__note' },
              isZh
                ? '本面板不会代你执行安装或修改配置——Secret 与设备注册归你所有。'
                : 'This panel will not install packages or modify config for you — secrets and device registration remain yours.',
            ),
          )
        : null,
      error ? createElement('div', { className: 'bm-error' }, error) : null,
      view === 'memories'
        ? createElement(
            'div',
            { className: 'bm-scroll' },
            createElement(
              'label',
              { className: 'bm-toggle' },
              createElement('input', {
                type: 'checkbox',
                checked: includeArchived,
                onChange: (event: { target: { checked: boolean } }) =>
                  setIncludeArchived(event.target.checked),
              }),
              isZh ? '显示已归档' : 'Show archived',
            ),
            memories.length === 0
              ? createElement('p', { className: 'bm-empty' }, isZh ? '尚未读取记忆。' : 'No memories loaded yet.')
              : memories.map((memory) =>
                  createElement(MemoryRow, {
                    key: memory.memory_id,
                    memory,
                    isZh,
                    onOpen: () => openDetail(memory),
                  }),
                ),
            expanded
              ? createElement(
                  'div',
                  { className: 'bm-detail' },
                  createElement(
                    'div',
                    { className: 'bm-detail__meta' },
                    `#${shortId(expanded.memory_id)} · revision ${expanded.revision} · ${sensitivityLabels[expanded.sensitivity] ?? expanded.sensitivity}`,
                  ),
                  createElement('p', null, expanded.content),
                  createElement('div', { className: 'bm-detail__sub' }, isZh ? '修订历史' : 'Revision History'),
                  revisions === null
                    ? createElement('div', { className: 'bm-item__meta' }, isZh ? '读取中…' : 'Loading…')
                    : revisions.map((revision) =>
                        createElement(
                          'div',
                          { key: revision.revision, className: 'bm-revision' },
                          createElement(
                            'span',
                            { className: 'bm-revision__badge' },
                            `r${revision.revision}`,
                          ),
                          createElement(
                            'span',
                            { className: 'bm-revision__body' },
                            revision.reason,
                          ),
                          createElement(
                            'span',
                            { className: 'bm-revision__meta' },
                            `${revision.created_at.slice(0, 16).replace('T', ' ')} · ${
                              revision.actor_device_id
                                ? `${isZh ? '设备 ' : 'Device '}${shortId(revision.actor_device_id)}`
                                : (isZh ? '系统' : 'System')
                            }`,
                          ),
                        ),
                      ),
                  createElement(
                    'button',
                    {
                      type: 'button',
                      className: 'bm-action',
                      onClick: () => {
                        setExpanded(null)
                        setRevisions(null)
                      },
                    },
                    isZh ? '收起' : 'Collapse',
                  ),
                )
              : null,
          )
        : createElement(
            'div',
            { className: 'bm-scroll' },
            candidates.length === 0
              ? createElement(
                  'p',
                  { className: 'bm-empty' },
                  isZh
                    ? '没有待决定的候选。推断事实不会静默成为长期记忆。'
                    : 'No pending candidates. Inferred facts never become long-term memories silently.',
                )
              : candidates.map((candidate) =>
                  createElement(CandidateRow, {
                    key: candidate.candidate_id,
                    candidate,
                    isZh,
                    onDecision: decide,
                  }),
                ),
          ),
      createElement(
        'div',
        { className: 'bm-footer' },
        createElement(
          'button',
          { type: 'button', className: 'bm-action', onClick: load },
          isZh ? '刷新' : 'Refresh',
        ),
        createElement('span', { className: 'bm-note' }, isZh ? '数据来自本地 Butler 记忆服务' : 'Data from local Butler memory service'),
      ),
    ),
  )
}
