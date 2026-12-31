// What the panel (panel/index.html) and the worker say to each other.

/** `restart`: open when Orca last quit and not since. `closed`: every other tab that is not open. */
export type Scope = 'restart' | 'closed'

export type Query = {
  search: string
  scope: Scope
  project: string
  agent: string
  /** Workspaces the person opened (true) or shut (false). */
  toggled: Record<string, boolean>
  /** Most rows to draw. */
  limit: number
}

export type Row = {
  id: string
  title: string
  agent: string
  agentName: string
  closedAt: number
  opening: boolean
  error?: string
}
export type Group = { id: string; name: string; project: string; count: number; open: boolean; rows: Row[] }

export type View = {
  scope: Scope
  restart: number
  closed: number
  /** When this Orca started, if the plugin saw it. */
  restartedAt: number | null
  matched: number
  projects: string[]
  agents: { value: string; label: string }[]
  groups: Group[]
  more: boolean
  job: { done: number; total: number } | null
}

/** What to reopen: one tab, one workspace, or everything the query matches. */
export type Target = { query: Query; group?: string; id?: string }

declare module 'orca' {
  interface PluginRequests {
    'tabs.view': { input: Query; output: View }
    'tabs.open': { input: Target; output: { ok: true } }
    'tabs.remove': { input: { id: string }; output: { ok: true } }
    /** Puts back the tab removed last. */
    'tabs.restore': { output: { ok: true } }
    'tabs.stop': { output: { ok: true } }
  }
  interface PluginPanelEvents {
    'tabs.changed': { at: number }
  }
}
