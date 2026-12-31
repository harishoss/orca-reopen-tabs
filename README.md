# Reopen Tabs

An [Orca](https://orca.dev) plugin. Quit Orca, open it again, and your agent terminal tabs are
gone. Reopen Tabs remembers them and resumes them.

![The panel listing the tabs that were open when Orca quit](assets/restart.png)

## Install

Turn plugins on in Orca under Settings → Plugins, then:

    orca plugin install harishoss/orca-reopen-tabs

Orca lists the access the plugin asks for and prints the command that approves it. Then open
**Reopen Tabs** in the right sidebar.

It can only bring back tabs it has seen, so it starts remembering from the moment you enable it.

## What you get

- **Click a tab** to resume it. Or reopen one workspace, or everything.
- Grouped by project and workspace, with search and project and agent filters once the list is long
  enough or mixed enough to need them.
- **Last restart** is what was open when Orca last quit. **Recently closed** is everything else: tabs
  you closed, and ones left closed after an earlier restart, each with the time it closed.
- A red count in the status bar, and one notification after a restart.
- Hover a tab and press ✕ to drop it from the list, with Undo.

## Agents

Any agent Orca can resume by session id. Tested with Claude Code and Codex. Others are untested, and
Pi may refuse older sessions.

## Limits

- Terminal tabs in local workspaces. SSH and remote hosts are not covered.
- Restart twice without reopening, and the older tabs move to **Recently closed**.
- Orca lists at most 50 agents per workspace. Beyond that, a tab you closed by hand can still count
  as lost.
- A chat resumed outside Orca is not detected, so two copies could run.
- Each reopened tab is a new agent process. Reopening more than 10 asks first.
- Needs Orca 1.4.300 or later. Tested on 1.4.327 on macOS.

## Access and privacy

| Access | Why |
| --- | --- |
| Read projects, workspaces and agent status | To know which tabs are open and where |
| Start and resume agents | To bring a tab back |
| Show notifications | The one reminder after a restart |
| Its own storage | The list of tabs: title, agent, session id and times |

It sends nothing anywhere. Like every Orca plugin with a background part, its code runs as your user.

## Develop

    orca plugin test .
    orca plugin validate .
    orca plugin dev load .

The panel is `panel/index.html`; the background part is `src/worker.ts`. Orca's test kit runs the
background part but not HTML panels, so check panel changes by eye.

One thing rests on behaviour Orca does not document: the plugin tells one Orca run from the next by
its parent process id.

## Licence

[MIT](LICENSE)
