# Subagents and delegation

T3 Code supports running parallel agents—either spawned natively by a provider or delegated through T3 Code's orchestration tools—so a parent thread can split up research, implementation, or reviews across models, worktrees, or machines.

## Two kinds of subagents

| Type                         | How it starts                                                                                                                                                        | Interactive?                                | Where approvals go                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | -------------------------------------------------------- |
| **T3-delegated subagent**    | Agent calls `delegate_task` (supports choosing another provider/model, an isolated git worktree, or a [linked machine](./remote-access.md#link-another-environment)) | Yes—has its own composer                    | In the child thread (and surfaced via parent)            |
| **Provider-native subagent** | Spawned internally by Claude, Codex, Grok Build, GitHub Copilot, Antigravity, fx, or Pi                                                                              | Read-only—message the parent thread instead | Bubbles up to the parent thread with the subagent's name |

> Tip: Type `@` and part of a model name (such as `@opus` or `@opus:opencode`) in your prompt to tell the agent which model to delegate to without changing the current thread's model.

## Ask a saved Bot

A Bot is a reusable role on one computer. Use **Bots → +** in the sidebar, or **+ → Bots** in the mobile composer. Give it a name, then write its instructions or start with a template. You can edit the Bot later from the same list.

- **Skills** names skills the Bot should use when relevant. This does not install skills, enable disabled tools or grant additional permissions.
- **Memory** holds short notes, one per line. Plain lines apply across projects. Use the project rule button to start a line scoped to that project. The scope filters what goes into the Bot's prompt. People who can read this computer's settings can still see its profiles. Keep credentials and private data out of them.

### Choose a conversation

- **Home chat** reopens a dedicated conversation. Expand the Bot in the sidebar and choose **Home chat** or the title of the existing home conversation. On mobile, open **Bots**, choose the Bot and tap **Home chat**. Home uses a separate scratch workspace. Use a project chat for work that needs a particular repository.
- **New chat** starts an independent conversation in a project you choose. It uses the Bot’s saved instructions and the notes for the selected project. Each chat keeps its own history.
- **@** sends one task from an existing thread. Type `@`, pick a Bot and check the recipient above the composer. Remove it there to send a regular message. A name in pasted text alone does not dispatch anything.

The first message creates a Home or project chat. A draft uses the latest profile synced from that computer when you send, including edits made on another device. Future turns in that chat use the current profile. You can ask another Bot for one task with `@` and then continue with the original Bot. Deleting a profile leaves the conversation readable. A server with only the original Bot feature supports single tasks until you update it.

### Use one Bot in several projects

Select the Bot’s name to expand or collapse its conversations without leaving your current chat. Choose **+** on the right of its row to start a new one, even when the list is collapsed. Pick a project on that computer to open an empty composer. Nothing is sent until you send a message.

On desktop and web, Bots from other connected computers stay in the sidebar when you switch projects. You can edit a remote Bot there and start a chat in one of that computer’s projects. The sidebar’s machine filter also applies to Bots. To create the first Bot on a computer, open one of its projects. Only Bots on the current computer are available for a one-off `@` request.

The same Bot can work on a recording app and a website in separate threads. The project belongs to the thread. Reopen either conversation by its title and project. You can also start one with **New chat** in the Bot’s chat bar or from the mobile Bots menu.

- Use **Add folder** to register an existing directory as a T3 project. On mobile, paste the path on the connected computer. This adds the project immediately.
- On desktop and web you can change a draft's project before sending its first message. Check the path and checkout. If you choose a separate Git worktree, T3 runs the thread in that checkout.
- After sending, open a new chat to work somewhere else. If the chosen project is unavailable, restore it or pick another one. Home keeps its separate workspace.
- To add a project rule, open a thread in that project and edit the Bot. An old profile's default folder no longer selects a destination.

### Ask another Bot for advice

In a personal designer’s chat, you can ask it to consult a company designer by name and then make its own recommendation. With T3 orchestration tools available, the first Bot can delegate a question to the other Bot on the same computer and in the current project. To send a specific question yourself, select the other Bot with `@` in an existing conversation.

The consultant gets its own instructions and notes for the calling project. Other project histories do not come along. Put reusable design principles in the Bot’s instructions and keep project details in project rules. The starting folder and memory filter do not restrict file access. Check the [permission mode](./permission-modes.md) before sharing a workspace.

### Delegate one task

Send a self-contained task and attach the evidence you want reviewed. A separate T3 subagent uses the selected model and workspace and starts without the parent conversation history. It can still access files and tools allowed in that workspace. Its answer returns to the original thread. Open the child to follow up in that conversation, or pick the Bot again for a fresh task.

If another turn is running, the request queues. Editing the queued text preserves the recipient. Cancel and resend to change it. If the selected profile changes or disappears before a one-off request starts, select a current Bot before trying again.

### Find work that needs attention

Open **Items** to see the Bot’s chats and delegated tasks on this computer. Choose a row to open the original thread. **Needs you** includes approvals, questions and plans awaiting action. **Blocked** includes failed and interrupted runs. **In progress** shows work still running. A returned answer appears under **Recent** until the thread is settled. **Closed** includes settled and cancelled work. These groups reflect thread activity. Review the result yourself before accepting it. Archived threads are hidden. On reconnect, lightweight clients keep Home, up to 25 recent chats and 25 recent tasks per Bot, plus ongoing work. Older threads remain in the project history.

## Follow and manage subagents

- Expand the work duration and select a subagent to see its timeline. Use **Show more** to reveal the remaining agents in place and **Show less** to shorten the list. On mobile, tap the agent count beside the collapsed duration to open **Agents**.
- **Side panel vs. main view**: On web and desktop, subagents open as a tab in the right panel by default (`Cmd`/`Ctrl`-click or middle-click opens in the main view). Change the default in **Settings → Chat → Open subagents and side chats in**.
- **Stopping & archiving**: Pressing **Stop** on a parent thread also stops its delegated subagents. Wait for or cancel active delegated tasks before archiving the parent thread.
- **Permissions**: A delegated subagent can never exceed its parent thread's [permission mode](./permission-modes.md).
- **PR watching**: Subagents cannot watch pull requests—the parent thread watches PRs instead.
- **Linked machines**: Delegating to a linked machine runs a regular thread on that host and wakes the parent when done; you can watch it live (read-only) without pairing directly ([Read a linked machine's threads](./remote-access.md#read-a-linked-machines-threads)).
