// Remembers every agent terminal tab, and brings back the ones that are gone.
import { createHash } from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import type { Query, Target, View } from './protocol'
import { match, record, view, type Seen, type Started, type Tab, type Workspace } from './tabs'

type Meta = { orca: number; run: number; told: number; started?: Started }

type Options = {
  /** Tells one Orca run from the next: Orca is this worker's parent. */
  orca: number
  /** When to look for lost tabs after starting; the last one also notifies. */
  startDelays: number[]
  /** How long a tab must stay missing before it counts as closed by the person. */
  settle: number
}

/** Tabs per stored value, well inside Orca's 256 KiB limit for one. */
const CHUNK = 500
/** An agent that was just resumed takes a while to show up. */
const STARTING = 30_000
/** No filters, for the places that need none. */
const EVERYTHING: Query = { search: '', scope: 'closed', project: '', agent: '', toggled: {}, limit: 0 }

const plural = (n: number) => `${n} ${n === 1 ? 'tab' : 'tabs'}`
const hash = (id: string) => createHash('sha1').update(id).digest('hex')

export function makeActivate(options: Options) {
  return function activate(orca: OrcaWorkerApi): void {
    const workspaces = new Map<string, Workspace>()
    const chunks = new Map<string, number>()
    const missing = new Map<string, number>()
    const errors = new Map<string, string>()
    const queued = new Set<string>()
    let run = 1
    let told = 0
    let swept = 0
    let started: Started = {}
    let queue: { workspace: Workspace; tab: Tab }[] = []
    let job: View['job'] = null
    let removed: { workspace: Workspace; tab: Tab } | null = null

    let last: Promise<unknown> = Promise.resolve()
    /** One job at a time, so two never write over each other. */
    function locked<T>(task: () => Promise<T>): Promise<T> {
      const next = last.then(task, task)
      last = next.catch(() => {})
      return next
    }

    const report = (what: string) => (error: unknown) => orca.log(`${what}: ${(error as Error).message}`)

    function later(ms: number, task: () => Promise<unknown>): void {
      const timer: unknown = setTimeout(() => void task().catch(report('timer')), ms)
      ;(timer as { unref?: () => void }).unref?.()
    }

    async function load(): Promise<void> {
      for (const key of await orca.storage.keys()) {
        if (!key.startsWith('w:')) continue
        const part = (await orca.storage.get(key)) as Workspace | null
        if (!part) continue
        const known = workspaces.get(part.id)
        if (known) Object.assign(known.tabs, part.tabs)
        else workspaces.set(part.id, part)
        chunks.set(part.id, (chunks.get(part.id) ?? 0) + 1)
      }
      const meta = (await orca.storage.get('meta')) as Meta | null
      const same = meta?.orca === options.orca
      run = meta ? (same ? meta.run : meta.run + 1) : 1
      told = meta?.told ?? 0
      started = meta?.started ?? {}
      if (!same) started[run] = Date.now()
      await saveMeta()
    }

    const saveMeta = () => orca.storage.set('meta', { orca: options.orca, run, told, started })

    async function save(workspace: Workspace): Promise<void> {
      const tabs = Object.entries(workspace.tabs)
      const parts = Math.ceil(tabs.length / CHUNK)
      const key = (i: number) => `w:${hash(workspace.id)}:${i}`
      for (let i = 0; i < parts; i++) {
        await orca.storage.set(key(i), { ...workspace, tabs: Object.fromEntries(tabs.slice(i * CHUNK, (i + 1) * CHUNK)) })
      }
      for (let i = parts; i < (chunks.get(workspace.id) ?? 0); i++) await orca.storage.delete(key(i))
      chunks.set(workspace.id, parts)
    }

    const ready = load()
    ready.catch(report('could not load saved tabs'))

    /** Records the agents of the given workspaces, or of all of them. */
    async function look(only?: string): Promise<void> {
      await ready
      const listed = (await orca.host.call('workspace.list')).workspaces
      for (const info of listed) {
        if (only && info.id !== only) continue
        if (info.hostId && info.hostId !== 'local') continue
        let agents
        try {
          agents = (await orca.host.call('agents.list', { workspaceId: info.id })).agents
        } catch (error) {
          report(`could not list agents in ${info.name}`)(error)
          continue
        }
        const seen = agents.filter((a) => a.agent && a.sessionId && a.terminalId) as Seen[]
        const known = workspaces.get(info.id)
        if (!known && seen.length === 0) continue
        const workspace = known ?? { id: info.id, name: info.name, project: '', tabs: {} }
        workspaces.set(info.id, workspace)
        const project = info.project ?? 'Folders'
        let changed = workspace.name !== info.name || workspace.project !== project
        Object.assign(workspace, { name: info.name, project })
        changed = record(workspace, seen, run, Date.now()) || changed
        // Orca lists at most 50 agents, so past that a missing one proves nothing.
        if (agents.length < 50 && markClosed(workspace, new Set(seen.map((a) => a.sessionId)))) changed = true
        if (changed) {
          await save(workspace)
          publish()
        }
      }
      if (!only) swept = Date.now()
    }

    /** A tab gone from a running Orca was closed, once it has stayed gone: quitting takes them all at once. */
    function markClosed(workspace: Workspace, open: Set<string>): boolean {
      let changed = false
      const now = Date.now()
      for (const tab of Object.values(workspace.tabs)) {
        if (open.has(tab.session)) {
          missing.delete(tab.session)
          continue
        }
        if (tab.gone || tab.run !== run) continue
        const since = missing.get(tab.session)
        if (since === undefined) {
          missing.set(tab.session, now)
          later(options.settle * 1.5, () => locked(() => look(workspace.id)))
        } else if (now - since >= options.settle) {
          tab.gone = true
          tab.closedAt = since
          missing.delete(tab.session)
          changed = true
        }
      }
      return changed
    }

    /** Events come in bursts; one waiting look per workspace covers them all. */
    function lookSoon(id: string): Promise<void> {
      if (queued.has(id)) return Promise.resolve()
      queued.add(id)
      return locked(() => {
        queued.delete(id)
        return look(id)
      })
    }

    const current = (query: Query) =>
      view(workspaces.values(), run, query, started, errors, job, new Set(queue.map((item) => item.tab.session)))
    const waiting = () => current({ ...EVERYTHING, scope: 'restart' })

    /** Tells open panels, and keeps the status bar count right. */
    function publish(): void {
      orca.panels.post('tabs.changed', { at: Date.now() })
      const now = waiting()
      const count = now.restart
      void orca.host
        .call('statusBar.update', { id: 'reopen', text: `${count} to reopen`, tone: 'danger', visible: count > 0 })
        .catch(report('status bar'))
    }

    async function resume({ workspace, tab }: { workspace: Workspace; tab: Tab }): Promise<void> {
      try {
        const { terminalId } = await orca.host.call('agent.resume', {
          workspaceId: workspace.id,
          agent: tab.agent as 'claude',
          sessionId: tab.session
        })
        errors.delete(tab.session)
        await locked(async () => {
          // A look may have saved the tab again since it was queued.
          const saved = workspace.tabs[tab.session]
          if (!saved) return
          Object.assign(saved, { terminal: terminalId, run, at: Date.now() })
          delete saved.gone
          delete saved.closedAt
          missing.set(tab.session, Date.now() + STARTING)
          later(STARTING + options.settle * 1.5, () => locked(() => look(workspace.id)))
          await save(workspace)
        })
      } catch (error) {
        errors.set(tab.session, (error as Error).message)
        report(`could not reopen ${tab.title}`)(error)
      }
    }

    /** Resumes one at a time (each starts an agent process) without keeping the panel waiting. */
    function open(items: { workspace: Workspace; tab: Tab }[]): void {
      const have = new Set(queue.map((item) => item.tab.session))
      const added = items.filter((item) => !have.has(item.tab.session))
      if (added.length === 0) return
      queue.push(...added)
      if (job) {
        job = { ...job, total: job.total + added.length }
        return publish()
      }
      job = { done: 0, total: added.length }
      publish()
      void (async () => {
        while (queue.length > 0) {
          await resume(queue[0]!)
          queue.shift()
          if (job) job = { ...job, done: job.done + 1 }
          publish()
        }
        job = null
        publish()
      })().catch(report('reopening'))
    }

    async function find({ query, group, id }: Target) {
      await locked(() => look())
      const found = match(workspaces.values(), run, query, started)
      // One tab is found wherever it is; a workspace or everything follows the panel's filters.
      if (id) return found.all.filter((item) => item.tab.session === id)
      return found.matched.filter((item) => !group || item.workspace.id === group)
    }

    async function status(): Promise<string> {
      await locked(() => look())
      const now = waiting()
      if (now.restart > 0) return `${plural(now.restart)} from the last restart. Open Reopen Tabs in the right sidebar.`
      if (now.closed > 0) return `Nothing from the last restart. ${plural(now.closed)} recently closed, in Reopen Tabs.`
      return 'All your tabs are open.'
    }

    orca.events.on('agent.status.changed', async (event) => {
      await ready
      const id = event.workspaceListId
      if (!id || !event.sessionId) return
      // Nothing to record when the tab is already saved as it is.
      const tab = workspaces.get(id)?.tabs[event.sessionId]
      if (tab && !tab.gone && tab.run === run && tab.terminal === event.terminalId) return
      await lookSoon(id)
    })
    orca.events.on('workspace.changed', async (event) => {
      const id = event.context?.workspaceId
      if (id) await lookSoon(id)
    })

    orca.panels.handle('tabs.view', async (query) => {
      await ready
      // Events keep the list current, so typing in Search does not ask every workspace again.
      if (Date.now() - swept > options.settle) await locked(() => look())
      return current(query as Query)
    })
    orca.panels.handle('tabs.open', async (target) => {
      open(await find(target as Target))
      return { ok: true as const }
    })
    orca.panels.handle('tabs.remove', async (input) => {
      const { id } = input as { id: string }
      await ready
      await locked(async () => {
        for (const workspace of workspaces.values()) {
          const tab = workspace.tabs[id]
          if (!tab) continue
          removed = { workspace, tab }
          delete workspace.tabs[id]
          await save(workspace)
        }
      })
      publish()
      return { ok: true as const }
    })
    orca.panels.handle('tabs.restore', async () => {
      await locked(async () => {
        if (!removed) return
        removed.workspace.tabs[removed.tab.session] = removed.tab
        await save(removed.workspace)
        removed = null
      })
      publish()
      return { ok: true as const }
    })
    orca.panels.handle('tabs.stop', () => {
      queue = queue.slice(0, 1)
      if (job) job = { ...job, total: job.done + queue.length }
      publish()
      return { ok: true as const }
    })

    orca.commands.register('reopen.status', status)
    orca.commands.register('reopen.restart', async () => {
      const items = await find({ query: { ...EVERYTHING, scope: 'restart' } })
      if (items.length === 0) return 'Nothing from the last restart is waiting.'
      // Each tab is an agent process; a large batch is confirmed in the panel.
      if (items.length > 10) return `${plural(items.length)} are waiting. Open Reopen Tabs to reopen them.`
      open(items)
      return `Reopening ${plural(items.length)}.`
    })
    orca.commands.register('reopen.workspace', async () => {
      const id = (await orca.host.call('workspace.readContext'))?.workspaceId
      if (!id) return 'No workspace is focused.'
      await locked(() => look())
      const items = match(workspaces.values(), run, EVERYTHING, started).all.filter((item) => item.workspace.id === id)
      if (items.length === 0) return 'Nothing to reopen here.'
      if (items.length > 10) return `${plural(items.length)} are closed here. Open Reopen Tabs to reopen them.`
      open(items)
      return `Reopening ${plural(items.length)}.`
    })

    // Settles the status bar item at once, so it does not sit there with nothing to say.
    void ready.then(publish, () => {})

    options.startDelays.forEach((delay, i) => {
      later(delay, async () => {
        await locked(() => look())
        publish()
        const now = waiting()
        // One quiet notification per restart, once Orca has had time to restore what it can.
        if (i !== options.startDelays.length - 1 || told === run || now.restart === 0) return
        const { delivered } = await orca.host.call('notifications.show', {
          title: `${plural(now.restart)} to reopen`,
          body: 'Open Reopen Tabs in the right sidebar.'
        })
        orca.log(`restart notification ${delivered ? 'handed to the system' : 'not shown: Orca refused it'}`)
        told = run
        await saveMeta()
      })
    })
  }
}

export default makeActivate({ orca: process.ppid, startDelays: [2_000, 5_000], settle: 10_000 })
