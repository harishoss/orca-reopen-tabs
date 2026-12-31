// The saved tabs: how what Orca lists is folded into them, and what the panel is shown.
// No Orca calls here.
import type { Group, Query, View } from './protocol'

export type Tab = {
  session: string
  terminal: string
  agent: string
  title: string
  /** The Orca run this tab was last seen open in. */
  run: number
  at: number
  /** Closed by the person while Orca was running, so no restart took it. */
  gone?: boolean
  closedAt?: number
}

export type Workspace = { id: string; name: string; project: string; tabs: Record<string, Tab> }

export type Seen = { sessionId: string; terminalId: string; agent: string; title?: string | null }

const NAMES: Record<string, string> = { claude: 'Claude', codex: 'Codex', pi: 'Pi', gemini: 'Gemini', opencode: 'OpenCode' }

export const agentName = (agent: string): string => NAMES[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1)

export const isClosed = (tab: Tab, run: number): boolean => tab.gone === true || tab.run < run

/** Terminal titles lead with spinners and marks; drop them. */
const clean = (title: string | null | undefined): string =>
  (title ?? '').replace(/^[^\p{L}\p{N}#[("'/]+/u, '').trim().slice(0, 80)

/** Folds the agents Orca lists now into a workspace. True when something changed. */
export function record(workspace: Workspace, seen: Seen[], run: number, now: number): boolean {
  let changed = false
  for (const { sessionId, terminalId, agent, title } of seen) {
    // /clear starts a new session in the same terminal and replaces the old one. Only within one
    // run: after a restart a terminal may be reused, and the lost session must be kept.
    for (const other of Object.values(workspace.tabs)) {
      if (other.terminal === terminalId && other.session !== sessionId && other.run === run) {
        delete workspace.tabs[other.session]
        changed = true
      }
    }
    const old = workspace.tabs[sessionId]
    const next = { session: sessionId, terminal: terminalId, agent, title: clean(title) || old?.title || 'Untitled', run, at: now }
    const same =
      old && !old.gone && old.run === run && old.terminal === next.terminal && old.title === next.title && old.agent === next.agent
    if (same) continue
    workspace.tabs[sessionId] = next
    changed = true
  }
  return changed
}

/** When each Orca run started, as far as the plugin saw. */
export type Started = Record<number, number>

/** Open when the run before this one ended: what the last restart took. */
const lostAtRestart = (tab: Tab, run: number) => !tab.gone && tab.run === run - 1

/** A tab closed by hand has its own time; one a restart took closed when the next run began. */
const closedAt = (tab: Tab, started: Started) => (tab.gone ? tab.closedAt : started[tab.run + 1]) ?? tab.at

type Match = { workspace: Workspace; tab: Tab }

/** The closed tabs a query asks for, newest first within each workspace. */
export function match(workspaces: Iterable<Workspace>, run: number, query: Query, started: Started) {
  const all: Match[] = [...workspaces].flatMap((workspace) =>
    Object.values(workspace.tabs)
      .filter((tab) => isClosed(tab, run))
      .map((tab) => ({ workspace, tab }))
  )
  const restart = all.filter(({ tab }) => lostAtRestart(tab, run))
  const rest = all.filter(({ tab }) => !lostAtRestart(tab, run))
  const inScope = query.scope === 'restart' ? restart : rest
  const words = query.search.toLowerCase().split(/\s+/).filter(Boolean)
  const matched = inScope
    .filter(({ workspace, tab }) => {
      if (query.project && workspace.project !== query.project) return false
      if (query.agent && tab.agent !== query.agent) return false
      const text = `${tab.title} ${workspace.name} ${workspace.project} ${agentName(tab.agent)}`.toLowerCase()
      return words.every((word) => text.includes(word))
    })
    .sort(
      (a, b) =>
        a.workspace.project.localeCompare(b.workspace.project) ||
        a.workspace.name.localeCompare(b.workspace.name) ||
        a.workspace.id.localeCompare(b.workspace.id) ||
        closedAt(b.tab, started) - closedAt(a.tab, started)
    )
  return { matched, all, inScope, restart: restart.length, closed: rest.length }
}

export function view(
  workspaces: Iterable<Workspace>,
  run: number,
  query: Query,
  started: Started,
  errors: ReadonlyMap<string, string>,
  job: View['job'],
  opening: ReadonlySet<string>
): View {
  const { matched, inScope, restart, closed } = match(workspaces, run, query, started)
  const groups: Group[] = []
  const members = new Map<string, Match[]>()
  for (const item of matched) {
    const list = members.get(item.workspace.id)
    if (list) list.push(item)
    else members.set(item.workspace.id, [item])
  }
  // Few enough to read at once, or searching: everything starts open.
  const openByDefault = matched.length <= 30 || query.search.trim() !== ''
  let room = query.limit
  let more = false
  for (const [id, items] of members) {
    const { name, project } = items[0]!.workspace
    const open = query.toggled[id] ?? openByDefault
    const shown = open ? items.slice(0, Math.max(room, 0)) : []
    room -= shown.length
    if (open && shown.length < items.length) more = true
    groups.push({
      id,
      name,
      project,
      count: items.length,
      open,
      rows: shown.map(({ tab }) => ({
        id: tab.session,
        title: tab.title,
        agent: tab.agent,
        agentName: agentName(tab.agent),
        closedAt: closedAt(tab, started),
        opening: opening.has(tab.session),
        // Left out when there is none: Orca refuses a field set to undefined.
        ...(errors.has(tab.session) && !opening.has(tab.session) ? { error: errors.get(tab.session)! } : {})
      }))
    })
  }
  const unique = (values: string[]) => [...new Set(values)].sort()
  return {
    scope: query.scope,
    restart,
    closed,
    restartedAt: started[run] ?? null,
    matched: matched.length,
    projects: unique(inScope.map((item) => item.workspace.project)),
    agents: unique(inScope.map((item) => item.tab.agent)).map((value) => ({ value, label: agentName(value) })),
    groups,
    more,
    job
  }
}
