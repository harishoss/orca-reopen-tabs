// Saved tabs and workspaces for the tests.
import type { Tab, Workspace } from './tabs'

/** `tabs` saved tabs spread over `workspaces` workspaces in four projects, all last seen in run 1. */
export function saved(tabs: number, workspaces: number): Record<string, never> {
  const storage: Record<string, unknown> = { meta: { orca: 1, run: 1, told: 0 } }
  for (let w = 0; w < workspaces; w++) {
    const own: Record<string, Tab> = {}
    for (let i = w; i < tabs; i += workspaces) {
      own[`s${i}`] = {
        session: `s${i}`,
        terminal: `t${i}`,
        agent: i % 5 === 0 ? 'codex' : 'claude',
        title: `Task ${i}`,
        run: 1,
        at: Date.now() - i * 60_000
      }
    }
    const workspace: Workspace = { id: `w${w}`, name: `workspace ${w}`, project: `project ${w % 4}`, tabs: own }
    storage[`w:seed${w}:0`] = workspace
  }
  return storage as Record<string, never>
}

export const listed = (workspaces: number) => ({
  workspaces: Array.from({ length: workspaces }, (_, w) => ({
    id: `w${w}`,
    kind: 'folder' as const,
    name: `workspace ${w}`,
    project: `project ${w % 4}`,
    path: `/tmp/w${w}`,
    branch: null,
    hostId: 'local'
  })),
  truncated: false
})
