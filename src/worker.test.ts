// `orca plugin test .` runs this against a fake Orca.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { listed, saved } from './fixtures'
import { makeActivate } from './worker'
import type { Query, View } from './protocol'

const everything: Query = { search: '', scope: 'restart', project: '', agent: '', toggled: {}, limit: 100 }
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))

type Agent = { agent: string; sessionId: string; terminalId: string; title: string; state: 'done'; stateStartedAt: number }
const agent = (session: string, terminal: string, kind = 'claude'): Agent => ({
  agent: kind,
  sessionId: session,
  terminalId: terminal,
  title: `✳ ${session}`,
  state: 'done',
  stateStartedAt: 1
})

/** One Orca run over the given storage; `open` is what each workspace shows. */
async function start(orca: number, storage: Record<string, never> | undefined, open: Record<string, Agent[]>, workspaces = 1) {
  const resumed: unknown[] = []
  const host = mockHost({
    storage,
    results: {
      'workspace.list': () => listed(workspaces),
      'agents.list': (params: unknown) => ({ agents: open[(params as { workspaceId: string }).workspaceId] ?? [] }),
      'agent.resume': (params: unknown) => {
        resumed.push(params)
        return { terminalId: `new${resumed.length}`, started: true }
      },
      'statusBar.update': () => ({ ok: true }),
      'notifications.show': () => ({ delivered: true })
    }
  })
  const worker = await mountWorker({ default: makeActivate({ orca, startDelays: [], settle: 20 }) }, { host })
  const view = async (query: Partial<Query> = {}) => {
    await pause(25)
    const answer = (await worker.request('tabs.view', { ...everything, ...query })) as View
    // Orca refuses an answer JSON cannot hold exactly, such as a field set to undefined.
    assert.deepEqual(answer, JSON.parse(JSON.stringify(answer)))
    return answer
  }
  return { worker, host, resumed, view }
}

test('a restart loses tabs, and one tap brings one back', async () => {
  const open = { w0: [agent('rotation', 't1'), agent('report', 't2', 'codex')] }
  const first = await start(100, undefined, open)
  assert.equal((await first.view()).closed, 0)
  await first.worker.deactivate()

  const second = await start(200, first.host.data().storage as Record<string, never>, {})
  const lost = await second.view()
  assert.equal(lost.restart, 2)
  assert.deepEqual(lost.groups[0]?.rows.map((row) => row.title).sort(), ['report', 'rotation'])

  // Removing can be undone.
  await second.worker.request('tabs.remove', { id: 'rotation' })
  assert.equal((await second.view()).restart, 1)
  await second.worker.request('tabs.restore')
  assert.equal((await second.view()).restart, 2)
  // The status bar says how many, in red.
  assert.deepEqual(second.host.callsOf('statusBar.update').at(-1), {
    id: 'reopen',
    text: '2 to reopen',
    tone: 'danger',
    visible: true
  })

  await second.worker.request('tabs.open', { query: everything, id: 'report' })
  await pause(20)
  assert.deepEqual(second.resumed, [{ workspaceId: 'w0', agent: 'codex', sessionId: 'report' }])
  assert.equal((await second.view()).restart, 1)
  assert.deepEqual(second.worker.refusals, [])
  await second.worker.deactivate()
})

test('the last restart never silently turns into older tabs', async () => {
  const open: Record<string, Agent[]> = { w0: [agent('old', 't1')] }
  const first = await start(100, undefined, open)
  await first.view()
  await first.worker.deactivate()

  // Restarted, not reopened, and a new tab used.
  const second = await start(200, first.host.data().storage as Record<string, never>, { w0: [agent('new', 't9')] })
  assert.equal((await second.view()).restart, 1)
  await second.worker.deactivate()

  // Restarted again: only what was open just before counts, and the older one is kept apart.
  const third = await start(300, second.host.data().storage as Record<string, never>, {})
  const lost = await third.view()
  assert.deepEqual(lost.groups[0]?.rows.map((row) => row.title), ['new'])
  assert.equal(lost.restart, 1)
  assert.equal(lost.closed, 1)

  await third.worker.request('tabs.open', { query: everything, id: 'new' })
  await pause(20)
  const after = await third.view()
  assert.equal(after.scope, 'restart')
  assert.equal(after.matched, 0)

  const older = await third.view({ scope: 'closed' })
  assert.deepEqual(older.groups[0]?.rows.map((row) => row.title), ['old'])
  assert.ok((older.groups[0]?.rows[0]?.closedAt ?? 0) >= (older.restartedAt ?? 0) - 60_000)
  await third.worker.deactivate()
})

test('a tab closed by hand is not counted as lost by the restart', async () => {
  const open: Record<string, Agent[]> = { w0: [agent('kept', 't1'), agent('shut', 't2')] }
  const first = await start(100, undefined, open)
  await first.view()
  open.w0 = [agent('kept', 't1')]
  await first.view()
  assert.equal((await first.view()).closed, 1)
  await first.worker.deactivate()

  const second = await start(200, first.host.data().storage as Record<string, never>, {})
  const lost = await second.view()
  assert.equal(lost.restart, 1)
  assert.equal(lost.closed, 1)
  assert.equal(lost.groups[0]?.rows[0]?.title, 'kept')
  await second.worker.deactivate()
})

test('2,000 tabs: the panel gets one page, can narrow it, and saves stay small', async () => {
  const run = await start(2, saved(2000, 40), {}, 40)
  const all = await run.view()
  assert.equal(all.restart, 2000)
  assert.equal(all.groups.length, 40)
  assert.equal(all.groups.flatMap((g) => g.rows).length, 0)
  assert.ok(JSON.stringify(all).length < 100_000)

  const narrow = await run.view({ search: 'task 1999' })
  assert.equal(narrow.matched, 1)
  assert.equal(narrow.groups[0]?.rows[0]?.title, 'Task 1999')

  const wide = await run.view({ toggled: Object.fromEntries(all.groups.map((g) => [g.id, true])) })
  assert.equal(wide.groups.flatMap((g) => g.rows).length, 100)
  assert.equal(wide.more, true)

  assert.equal((await run.view({ project: 'project 1' })).matched, 500)
  assert.equal((await run.view({ agent: 'codex' })).matched, 400)
  await run.worker.deactivate()
})

test('one workspace with 2,000 tabs is saved in parts under the size limit', async () => {
  const many = Array.from({ length: 2000 }, (_, i) => agent(`session-${i}-0123456789012345678901234567`, `terminal-${i}`))
  // Orca lists 50 at most, so a full answer must never mark the rest as closed.
  const open = { w0: many.slice(0, 50) }
  const run = await start(2, saved(2000, 1), open)
  await run.view()
  const parts = Object.entries(run.host.data().storage).filter(([key]) => key.startsWith('w:') && !key.includes('seed'))
  assert.equal(parts.length, 5)
  for (const [, value] of parts) assert.ok(JSON.stringify(value).length < 256 * 1024)
  await run.worker.deactivate()
})
