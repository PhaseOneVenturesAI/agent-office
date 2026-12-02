# Private HQ

Back to the [README](../README.md).

Set these variables on the office server, then restart it:

```sh
AGENT_OFFICE_HQ_OWNER=Jonathan
AGENT_OFFICE_HQ_MANAGERS=ivan@example.com,Eddie
```

Each entry is an account name or, if it contains `@`, the email Cloudflare Access signs that account in as; both match case-insensitively. An email keeps matching if the account is renamed, and an account that only shares the name doesn't get in. The owner can be either too; an email owner is shown by the office name of the account that email signs in as (or, before that account exists, by the part before the `@`). Only the owner and the named managers see HQ in the elevator or can enter it. Admin status alone gives no access. With no owner configured, no HQ opens and ordinary floors keep their behavior. Turning the owner setting off also hides an existing HQ. The server keeps its identity in `hq.json` (mode `0600`) and its local folder under the office data directory; it has no repository and cannot be kicked off. Only its owner can remove it. Leaving the owner configured recreates it on the next server restart.

## Link your Mac

On the Mac that holds your projects, run:

```sh
agent-office link https://office.example
```

The command prints an approval link. Open it in a browser signed in to the office as the HQ owner, then choose **Approve** or **Deny** on “Link <computer name> to your office?”. You can also answer pending requests from HQ's **Link your Mac** panel. Only the owner can see or answer them; managers and admins have no bypass. One pairing can wait per owner, and it expires after ten minutes. The approval URL contains a request ID, never the pairing secret or link token. The waiting Mac receives the approved token once.

Leave the command running to publish the snapshot. The token is bound to the owner and computer and has no automatic expiry. It is stored under `~/.agent-office/link/`, with directory mode `0700` and file mode `0600`. No browser device key or `--owner-key` is used for the Mac link. The owner can **Revoke** a link from the HQ panel; this disconnects it and rejects its token. The panel lists each computer with **Connected** or **Offline since <time>**. Retired cubby and HQ join flags point to `agent-office link <url>`. Ordinary satellite joins remain supported.

The harness-managed LaunchAgent uses the same command with `--run`:

```sh
agent-office link https://office.example --run
```

This mode uses the saved token and never starts pairing. Without a token it prints the one-time setup command and exits with code `78`, which the harness must treat as needing setup rather than repeatedly relaunching. The Office CLI does not install the LaunchAgent. Network reconnects wait 1, 2, 4, 8, 16, then at most 30 seconds. Stop a foreground link with Ctrl-C.

Each link log line starts with an ISO UTC timestamp. Reconnect messages include the HTTP status, socket error code or WebSocket close code when available. For the harness LaunchAgent, see `~/Library/Logs/agent-office-link.log`.

For an office behind Cloudflare Access, the link automatically reads the existing `cloudflared access token --app` cache. It never launches a login or follows a credential-bearing redirect. If Access refuses the connection, the running link logs the sign-in command after the timestamp:

```sh
Cloudflare sign-in needed: run `cloudflared access login https://office.example`
```

The run loop retries every five minutes without exiting, reading the cache again on each attempt. Complete that sign-in locally; the next retry can reconnect. A first-run pairing refused by Access prints the same instruction; sign in and run `link` again.

To stop sign-in expiry from disconnecting the Mac, give the link a Cloudflare Access **service token** (a Service Auth policy on the office's Access application). Save its Client ID and Secret, created by your Cloudflare admin, as `~/.agent-office/link/cf-service-token.json` with mode `0600`:

```sh
printf '%s' '{"clientId":"<client id>","clientSecret":"<client secret>"}' > ~/.agent-office/link/cf-service-token.json
chmod 600 ~/.agent-office/link/cf-service-token.json
agent-office link https://office.example --check-access
```

When that file exists, the link sends `CF-Access-Client-Id` and `CF-Access-Client-Secret` on every pairing and poll request and on the `/ws/node` websocket, instead of the cloudflared login. It reads the file again for each connection, so replacing the token takes effect at the next reconnect. The values are only sent to an `https` office and are never logged or printed. Without the file, the cloudflared login is used as above. If the file is readable by anyone else, is a link, or lacks either field, the link refuses to start and names the fix (under `--run` it exits `78`). `--check-access` makes one request and prints only `service token OK` or `refused (<reason>)`.

### Mac plan limits

Turn on **⏳ Plan limits** in the office menu. The HQ owner sees the linked Mac's accounts alongside office sign-ins, grouped by the Claude, Codex and Kimi tabs. The link checks `~/.claude`, `~/.claude-info`, `~/.codex` and `~/.kimi-code`. It uses the local Claude and Codex executables and the Kimi CLI's saved sign-in. Claude account names come from the local part of the email when available, with **default** and **info** as fallbacks.

For additional homes or custom account labels, put a `limitsHomes` array in `~/.agent-office/link/config.json` on the Mac:

```json
{
  "limitsHomes": [
    { "provider": "claude", "home": "~/.claude", "label": "jonathan" },
    { "provider": "claude", "home": "~/.claude-info", "label": "info" },
    { "provider": "claude", "home": "~/.claude-work", "label": "work" }
  ]
}
```

Use absolute paths or paths starting with `~/` and short labels of up to 24 characters. The link reports up to 12 accounts. It samples at most once every two minutes while an owner client is connected. Samples stay in server memory through a link outage and are marked stale five minutes after their last successful read. Read failures show **Mac read unavailable**. The link sends only provider and account labels, plan labels, usage percentages, timestamps and a failure flag. Credentials, full email addresses and home paths stay on the Mac.

### Snapshot sources and privacy

By default the link reads `~/Documents/GitHub/AgentHarness/projects.json`, with `~/Documents/AgentHarness/projects.json` as the older fallback. Project keys supply project identities. A linked repository floor shows its project's name, or the optional `displayName` when one is set; HQ shows `displayName` too. App entries use `leadSessionId` (or `leadThreadId`), `leadAppSession`, and department `sessionId` or `appSession`. T3 entries use `transport: "t3"`, `t3ProjectId`, `t3ThreadId`, and department `t3ThreadId`. Other entry fields the link uses include `displayName`, `path`, `url`, `localState`, `hostId`, `sidebarGroup`, and department `department` and `title`. The link checks `office` to filter hidden entries. It never consults `lead`, `note`, `historicalLead` or `creativeLineage`. Entries marked `office: "hidden"`, `localState: "archived"` or `"remote-only"`, and missing paths, are excluded together with their workers and needs. Git verifies existing worktree roots; ordinary linking does not clone repositories. Studio drafts and explicit Open/Add actions are described below.

Every 15 seconds, the snapshot includes at most 12 projects and 64 scoped live workers, within a 60 KiB frame. Each project contributes AgentHarness presence records with cleaned lead matching IDs, needs from the selected harness's state directory, its published `.agent-office/pitch.json`, and cleaned `.agent-office/draft.json` boards. Oversized frames shorten text and omit optional pitch/board detail or needs lines while preserving project and worker identities. Draft boards are collected for the server; Studio feedback reaches the lead through the talk relay described below.

For app-transport leads, the read-only Claude session registry, `~/.claude/sessions/*.json`, is limited to 256 regular files of at most 16 KiB each. Main leads match `leadSessionId` or `leadAppSession`; department leads match `sessionId` or `appSession`, against a record's `sessionId` or `bridgeSessionId`. A valid record's `status` (`busy` or `idle`) and `updatedAt` supply the lead status while its process is alive. Missing, malformed or dead records produce `off`. Only the status and update time enter the snapshot, attached to the already-cleaned lead. HQ displays **working**, **idle** or **offline**, plus **N helpers** when workers are live. Helper presence is tracked separately from lead activity. T3 projects read lead status from their registered threads.

In legacy mode, the link also runs one fixed local command at startup and every five minutes to refresh needs:

```sh
python3 ~/Documents/GitHub/AgentHarness/doctor.py
```

It uses no shell, accepts no office-supplied command or arguments, times out after 60 seconds, and logs failures while continuing the link. It does not start another refresh while one is running.

Local project paths, session-registry names, process IDs, working directories, socket paths, app-session identities, registry prose and raw transcripts never leave the Mac. Explicit lead replies are sent through the talk relay to the owner. Cleaned lead IDs reach the server only for matching and never reach browsers. Presence worker IDs are opaque hashes of the run record, never process IDs. URL credentials and query strings are removed from repository links. Published pitch and board text is intentionally sent; source files and raw registry records are not. A local lock prevents two links on the same Mac. Link records persist privately in `hq-macs.json`; snapshots stay in server memory and are republished after a restart.

HQ uses the freshest connected Mac link snapshot. Remembered leads remain reachable in the interface and show offline when their snapshot goes stale. Repository slugs or project names associate matching open floors. A project whose projects.json `url` is not a GitHub URL takes its repository from the checkout's `origin` remote, read from its git config on disk (no git command, no network). Mac-linked leads appear at HQ and on their own project floor with the same chat. Each project's lead card and portfolio entry can open its published pitch read-only. Pitch verdicts use the owner account and the same `lead.send` relay; the link saves them on the publishing Mac.

Managers receive projects, lead statuses, helpers and needs counts/age, but no link controls, pairing secrets, tokens, local paths, matching session IDs or needs text. Outsiders receive names and statuses for linked leads and helper titles on their current project floor, never doing lines or HQ conversations. Mac manager messages stay held for the owner until Pass on; they can also be declined. On project floors, coworkers and visiting managers see status and helper titles. Card feedback and Pass on require the owner account; device files are ignored.

## Registry switch

The Mac link defaults to AgentHarness. Activate the switch only after HarnessNext provides both dependencies on the linked Mac:

- **Registry** at `~/Documents/GitHub/HarnessNext/projects.json`, published atomically as a regular JSON file up to 256 KiB. Use the existing top-level `{ "projects": { "Project Name": { ... } } }` shape and the entry fields under Snapshot sources and privacy. Include existing identities, including hidden, archived and remote-only entries, the optional `cofounder` registration, and `"newProjectTransport": "t3"` when New and Add should create T3 leads. Use absolute filesystem paths for local projects.
- **Writer** as a regular executable, for example `~/Documents/GitHub/HarnessNext/bin/office-harness`. Both commands receive `AGENT_HARNESS_PROJECTS` with the descriptor's resolved registry path and `AGENT_HARNESS_STATE` with `~/Library/Application Support/HarnessNext` resolved to an absolute path. The writer must use those paths for registry writes and the Office request queue, and serialize writers that act on the same registry.
- **`new-project --help`** exits `0` and lists `--path`, `--department` and `--json`. **`new-project <Name> --path <absolute path> --json`** registers the project and lead synchronously before returning. **`new-project <Name> --department <Dept> --json`** looks up the registered path and registers that department lead. Both exit `0` and emit a single JSON object on stdout with string `t3ProjectId` and `t3ThreadId`. IDs contain 1–256 ASCII letters, digits, or `_ . : % -`. Exit `1` on operation failure and `2` on invalid arguments. The link treats any nonzero status, timeout, or invalid identifiers as failure. It invokes the writer directly with a 120-second timeout.
- **`office-requests`** takes no arguments. Process schema 1 from `$AGENT_HARNESS_STATE/office-requests` as described under [New projects and Add your project](#new-projects-and-add-your-project). Update the same registry and move request files into `done/` or `rejected/` as appropriate. Exit `0` when all requests succeeded or the queue was empty, and `1` if any request was pending, rejected or skipped. Standard output may contain human-readable summaries. The link discards command output and uses the receipts for status. Processing runs in the background with a 30-second limit.

Prepare the descriptor in the link directory and rename it into place as `~/.agent-office/link/registry-source.json`, owned by the link user with mode `0600`. Use normalized absolute paths or paths starting with `~/`. The descriptor, registry and executable must be regular files on symlink-free paths. Substitute the actual writer path in this example:

```json
{
  "source": "harnessnext",
  "projectsFile": "~/Documents/GitHub/HarnessNext/projects.json",
  "harnessBin": "~/Documents/GitHub/HarnessNext/bin/office-harness"
}
```

The link checks both legacy locations if they exist. It compares the exact project-name keys and each project's `path`, `t3ThreadId`, `transport` and `localState`, including missing entries or fields. An identity-matched copy allows the link to publish the successor listing for a read-only rehearsal. New, Open and Add become available once all legacy copies have been moved aside. Pause legacy registry writers and drain their Office request queue before moving the old files to a backup path. The active link lists only HarnessNext projects and retains private Mac link receipts for retries. It pauses the legacy needs refresh because the legacy doctor reads the old registry. HarnessNext can publish optional `needs.json` in its own state directory.

If identities differ, the link clears the HQ listing for that Mac and refuses New, Open and Add. The owner's Mac link panel shows **Two project registries disagree; finish the harness switch**. The local log names the affected project keys and identity field names. A missing or unsafe dependency and an invalid descriptor also clear the listing and refuse those actions. The Mac link panel identifies the dependency to check.

What stays on AgentHarness paths even when the switch is active (out of scope for this switch, a further activation dependency): the link still writes its hook capability file `office-link.json` (port and token) into `~/Library/Application Support/AgentHarness/`, and still reads worker presence from `~/Library/Application Support/AgentHarness/runs`. Until HarnessNext reads that capability file and writes presence records there, or the link gains a successor state path, HarnessNext hooks and helpers won't report activity. Registry, writer and needs are the only parts the switch moves.

The symlink checks walk every parent directory of the registry and writer up to `/`. If your home or Documents folder sits behind a symlink, the switch reports the registry as unavailable; use the real path.

To roll back, pause successor writes, reconcile any changes made after cutover into the legacy backup and restore it to its original path. Rename the descriptor out of the link directory or delete it. The next snapshot uses the legacy configuration again without a Mac link restart. The successor request queue remains available for reconciliation.

## New projects and Add your project

The HQ owner, signed in through Cloudflare Access, can press **New project** in the elevator, HQ portfolio or `/lite`. Managers and coworkers cannot start, review, open or add projects. The existing v8 direction is Jonathan’s approved phase 4 brief (2026-11-27); the link registry replaces the plan’s proposed direct writes to the harness registry.

Give the project a name (up to 60 characters). The admitted Mac link derives a safe folder name, exclusively creates `~/Documents/GitHub/<Folder>`, runs `git init -b main`, and creates `.agent-office/`. If the selected registry has `newProjectTransport: "t3"`, its writer’s `new-project` command registers the project as a draft and starts a T3 lead. The paired Mac link queues Studio instructions on that thread and uses the same thread for chat. With app transport, the link starts a headless Claude subscription session and resumes it for subsequent messages. Both transports get the same Studio instructions for keeping the draft board and screen versions current.

If the harness could not register the T3 lead, check the project folder and its T3 thread on the Mac before retrying. An unsuccessful command can leave a folder or thread behind.

`AGENT_OFFICE_PROJECT_STARTERS`, `AGENT_OFFICE_KICKOFF_REMOTE` and `AGENT_OFFICE_KICKOFF_ORG` are ignored with a startup notice. The VPS never creates a draft git checkout or commits one. Old `drafts/<id>` folders are logged for admin cleanup and left untouched; old floors use separate presentation metadata.

Only the owner sees the private Studio floor and its screen images. The VPS stores the floor identity and room metadata. Walk up to the Studio lead or table and press **E** to chat. The Mac publishes cleaned `.agent-office/draft.json` boards every three seconds while a draft exists (otherwise the normal fifteen-second interval). The link reads referenced images under `.agent-office/design/` and cleans them for the owner’s board. Active T3 helpers attached to the project and Mac workers marked as designers uncover up to two desk pods.

Each idea and screen offers **👍**, **👎** and **Change this…** on desktop and phone. Screens may include a positive integer `version` (up to 1000). Keep versions as separate cards with different stable IDs and the same title: the review window compares them side by side and **Approve** targets the selected version. Every review is a compact message to the Studio lead through the normal conversation relay. The decisions view updates when the lead writes the board; clicking a verdict does not invent a decision locally. Card feedback is also saved by the link to `.agent-office/feedback.json` before notifying the lead. Old draft boards can receive feedback when their project is registered on the Mac link; their table directs the owner to start a New project.

Press **K** while aiming at the Studio table, or **Open floor** in `/lite`, and type the exact project name. The Mac writes the cleaned board through `kickoffDocuments` (README, brief, plan, feedback, design system, tokens and approved screen files), stages those explicit files and commits them. It then runs:

```sh
gh repo create PhaseOneVenturesAI/<slug> --private --source . --push
```

This uses the Mac’s GitHub sign-in. Existing remotes or an already-existing GitHub repository are refused; the link does not force-push or silently reuse them. Other staged changes must be committed or unstaged locally first. A failure leaves the local project intact for inspection; if GitHub creation or push partly succeeded, inspect that remote before retrying. The office receives only the project name, repository slug and a short result, never command output or local paths.

After success, the office uses its normal repository-floor clone path and reuses an existing floor for the same repository. On the Studio floor, the lights come on row by row and the desk covers lift. Then you arrive on the public floor and hear its gong. Everyone sees its **New** badge in the elevator. The public floor keeps the Design book and brand poster. The Studio conversation becomes the main lead’s repository conversation. In T3, the main-lead instructions go to the same thread. Replaying a T3 operation uses the original request key for that prompt. The office retires the private Studio floor. The office server needs its normal GitHub read access to clone the private repository, and reports clone failures separately from the completed Mac operation.

**Add your project**, in the HQ portfolio and `/lite`, takes `owner/repo` (for example `PhaseOneVenturesAI/Skedaddle`) or a folder name already under `~/Documents/GitHub`. The Mac verifies an existing folder’s GitHub origin or runs `gh repo clone owner/repo <folder>`. It preserves an existing registered lead; if there is none, it starts a main lead using `newProjectTransport`. Pressing Add is the explicit request to open that repository’s public floor. Duplicate adds reuse one floor.

The selected harness writes its own registry. The link separately and atomically writes its private receipts file `~/.agent-office/link/projects.json` (directory `0700`, file `0600`), with `name`, `path`, `url`, `localState`, and the chosen lead identity. App entries store `leadSessionId`; T3 entries store `transport: "t3"`, `t3ProjectId` and `t3ThreadId`. Draft entries also store `office: "draft"`. In legacy mode, snapshot and chat resolution merge this with the harness registry. A harness entry with the same name or canonical path wins, including hidden and archived entries. With exact harness precedence, an existing harness entry without a lead, or still marked draft after Open, remains authoritative until the harness processes the request. The link retains its newly started session and never starts a duplicate while that registration is pending. With the switch active, only projects published by HarnessNext appear in the listing.

App New, Open for either transport, and Add when the harness still needs to register or promote the project write an atomic `0600` request under `~/Library/Application Support/AgentHarness/office-requests/<id>.json` in legacy mode or `~/Library/Application Support/HarnessNext/office-requests/<id>.json` with the switch active. Schema 1 contains `kind` (`new-project`, `kicked-off` or `add-project`), `id`, `createdAt`, `project`, `folder`, nullable `repoUrl` and `leadSessionId`, and `source: "office-link"`. The selected writer registers T3 New directly as a draft. T3 Open and Add use requests to promote draft entries. For requests, the optional `done/<id>.json` receipt is shown as a bounded status in the owner’s Mac link panel; a missing receipt does not gate an office-created project. No raw harness receipt prose or paths are sent.

All Studio modals have a top-right **✕** and **Esc** close, using the office’s existing return-to-mouse-look behavior. Commands use fixed executable arguments, no shell, bounded output and timeouts. Chat and review text never authorize spending, publishing or contacting anyone.

## Talking to your leads (office side)

Press **E** at a linked main lead, department lead or the **Cofounder** head desk in HQ. The portfolio's **Talk to** buttons also reach leads beyond the six furnished project areas. On a project floor, only that project's linked leads appear, near the entrance. Their identity and conversation are the same in both places. In `/lite`, the **Leads** list puts Cofounder first, followed by each project's leads, and opens the same phone-friendly chat.

Only the configured HQ owner's signed-in Cloudflare/office account can talk directly. No browser device keys are needed for linked leads. Coworkers see the owner/project/title nameplate and status on project floors. Managers see the list read-only and can **Send to owner**: the message stays held until the owner chooses **Pass on**. Passing it on uses the same Mac relay, labelled `<manager name> (held, passed on by <owner name>)`, and its reply appears only in the owner's conversation. Managers cannot direct leads or approve their work.

Chats show queued, delivered, working, replied or failed. When disconnected, sending fails with **Your Mac link is offline**. Failed turns point you to T3 or the Claude app when HQ knows the lead’s transport. Otherwise, check the lead on your Mac. Messages are never automatically replayed after an office restart. Pending messages become failed on office restart, after a two-minute link-disconnect grace period, or after 31 minutes without a reply (the link itself waits up to 10 minutes for a busy lead, then 20 for its reply). One message can be in flight per lead, with ten sends per minute per owner. Cofounder shows **status unknown** until the link publishes its optional status.

The office keeps the last 50 conversation entries per lead in `hq-talk.json` and held manager messages in `hq-messages.json`, both in the server data directory, atomically replaced with mode `0600`. Held messages keep their existing five-waiting-message and 30-second send limits, expire after 24 hours and are removed after 48 hours. Restarts preserve the queue and its decisions. Conversation data is owner-only; the relay sends project name and department index (or Cofounder), never local session IDs or filesystem paths.

Every chat has a top-right **✕** and **Esc** close; in the 3D office both return directly to mouse-look.

## Talking to your leads (Mac link side)

The Mac link accepts validated `lead.send` messages only after its authenticated `hq.ready` handshake. It resolves main and department leads from the same visible project entries and department order as the snapshot, and the Cofounder from the top-level `cofounder` registration. For app transport, when the registered Claude chat is open, the link waits for it to become idle, then delivers one attributed message through its local authenticated inbox socket. Otherwise it resumes the registered native session headlessly with the existing Claude subscription checks; an app-only registration must first be opened in the Claude app. Cofounder headless resume currently fails explicitly because its registration contract supplies no working directory. The link permits one outstanding turn and five waiting messages per lead, with twenty pending messages across all leads. It never delivers to hidden, archived or remote-only projects.

Inbox replies arrive through the harness Stop hook. The link publishes a private `office-link.json` capability file (mode `0600`) in `~/Library/Application Support/AgentHarness`, naming its authenticated localhost activity endpoint, and writes a private `office-turns/<sessionId>` marker for each inbox turn. Only a Stop carrying the matching session and turn returns a reply to the office. Busy waits fail after ten minutes; an inbox turn without a reply fails after twenty minutes. Headless replies come directly from NativeLead and do not write a hook marker. Hook events also feed the live work projection described below; that projection never includes a hook prompt or reply. Session identities, paths, working directories, process IDs, socket paths, peer tokens, and the localhost capability token stay on the Mac in this chat path; only the turn ID, delivery state, bounded assistant reply or short failure message returns to the office. Existing snapshot metadata is described above. Office text supplies no executable, path, socket or CLI argument, and a cross-session message does not grant approval for merges, deployments or spending.

The manual inbox contract is `node --import tsx tests/contract/inbox-contract.mjs <trusted-project-dir>`. It starts and cleans up a throwaway Haiku background session, uses a copy of the real harness hook from commit `bf5d53b`, and checks inbox delivery followed by a `pong` reply. It is deliberately excluded from `npm test` and must be run locally by the lead.

## Leads on T3

The harness selects `"transport": "t3"` per project, with `t3ProjectId`, a main `t3ThreadId`, and `departmentLeads[i].t3ThreadId`. Cofounder uses its own `transport` and `t3ThreadId`. Other values, or an absent switch, retain the app path. These identifiers stay on the Mac; they do not enter snapshots or activity frames. The link does not write the harness registry. Tools use MCP 2025-06-18. `events/poll` uses T3's events extension per request (protocol `2026-07-28`, `Mcp-Method` and `Mcp-Name` headers, and the events client capability in `params._meta`); if it is unavailable the link retries every 10 minutes. Either way, each thread with a pending office message is also read directly every 3 seconds as a backstop; a finished run counts by its status (`completed`, `failed`, `cancelled`, `interrupted`), since T3 can report `settled: false` for a completed run.

T3 admits outside MCP clients only through its own OAuth, so the link pairs once: run `agent-office link --t3-pair` on the Mac (it waits 15 minutes for approval, or up to 24 hours with `--hours <1–24>`). It registers the link with T3 (a loopback redirect on 127.0.0.1), prints T3's approve URL, and asks only for `orchestration:read orchestration:operate` with PKCE (S256). Jonathan approves it once in T3. The link exchanges the code and saves the grant in `~/.agent-office/link/t3-oauth.json` (`{schema:1, issuer, clientId, accessToken, scope, expiresAt, pairedAt}`, owned by the current user, mode `0600`). T3 offers no refresh grant; an approval lasts about 30 days. When it expires or is revoked, T3 targets fail with **T3 approval expired or was revoked; run `agent-office link --t3-pair`**. With no approval file they fail with **T3 isn't connected on this Mac**. The link rejects symlinks, unsafe permissions and malformed files, never logs or forwards the token, and never issues `t3 auth session` tokens (T3's MCP endpoint does not accept them). The only production endpoint is `http://127.0.0.1:3773/mcp`; redirects are refused. An alternate IPv4-loopback port is accepted only inside Node's test runner.

The dependency-free client initializes MCP, sends `notifications/initialized`, retains the `Mcp-Session-Id` header, and supports JSON and bounded SSE responses. It cancels the response stream after the matching RPC reply. A lost session clears the handshake so the next request reconnects.

Office messages go through `t3_thread_send` with `message`, `mode: "auto"`, and the office message id as `clientRequestId`. The message identifies Jonathan, or the manager whose held message Jonathan passed on, and asks the lead to answer in the thread. Delivery is shown with path `t3`. Main leads, registered department leads (including pitch-room conversations) and Cofounder use this same path. Missing departments retain the instruction to ask the project lead to add them. **T3 leads are never resumed headlessly** and never use Claude's inbox sockets or session inventory.

The link polls `events/poll` separately for `thread.run_settled` and `thread.needs_input`, every 3 seconds with an office message pending and every 30 seconds otherwise. It persists each cursor after processing its events. A truncated poll or `notifications/events/active` notification triggers a full read of every pending thread from its stored position. A 60-second list/read fallback also checks pending turns. A pending input request shows **Needs your answer in T3** while keeping the office message waiting.

When a run settles, the mirror concatenates only timeline items with `type: "assistant_message"`, `createdBy: "agent"` and that office message's exact `runId`, capped at 4,000 characters. Other runs advance the stored position without becoming office replies. The settled read also revisits the office turn's original position because streaming entries can change in place.

The private journal `~/.agent-office/link/t3-positions.json` is atomically replaced with mode `0600`. It stores per-thread positions, event cursors, and pending `{officeId, threadId, runId, afterPosition, message, sentAt}` records. `runId` is temporarily null before the send response, covering a crash during delivery. Completed reply text is retained there while the office connection is unavailable. No token is stored in this journal. The original position-only file is upgraded on the next write.

On link startup and after a T3 connection loss, the link reconciles pending runs and re-sends any not found settled using the same `clientRequestId` and `auto` mode. T3 deduplicates the request; a changed returned run id replaces the saved one. Pending messages expire after 31 minutes with **No reply yet; check the lead in T3**. The office accepts replies across link reconnects from any admitted Mac link node of the same owner, gives an offline link two minutes to reconnect, and keeps its 31-minute limit. An office-server restart still marks its in-flight conversations failed.

The Mac snapshot sends the registered transport so HQ can direct you to the right app even before delivery. Status and helper observations use the thread list and read details for pending request counts. Starting and running threads show **Working**. A pending request shows **Waiting** and raises the hand of the main lead, department lead or Cofounder whose thread has the request. Idle and finished threads show **Idle**. Missing or unrecognized status shows **Status unknown**. Busy child threads with a registered parent and a `subagent` or `fork` relationship appear as helpers with cleaned titles and opaque identities. Settled, archived and finished children are excluded. Hook activity follows an exact registered thread identity or an unambiguously owned Git-verified working directory. A shared worktree needs a matching thread identity to distinguish its leads. Hidden and archived projects are excluded. App targets retain session-based matching.

With `newProjectTransport: "t3"`, New project and Add require `new-project --help` to exit successfully and list `--path`, `--department` and `--json`. The default executable is `~/Documents/GitHub/AgentHarness/bin/agent-harness`. The [registry switch](#registry-switch) selects the HarnessNext executable. If the CLI is missing the required flags, New and Add fail before any folder or clone change with **Starting T3 leads needs agent-harness new-project (harness B9)**. The link runs `new-project <name> --path <absolute path> --json` (or `new-project <name> --department <department> --json` for a department lead) directly with fixed arguments and a 120-second timeout, and validates its JSON `t3ProjectId` and `t3ThreadId`. The harness registers the project in its registry and owns the kickoff. The link keeps a private receipt in `~/.agent-office/link/projects.json` and reads the opening assistant reply when available. Existing leads are reused, and app-transport projects follow the app creation flow.

For manual pre-flight only, run `node tests/contract/t3-contract.mjs <token-file> <throwaway-thread-id>`. It sends an office-style message twice with one request id, checks the same run id, waits through events for settlement, checks that the actual mirror returns `pong`, and prints `PASS`. This script sends real messages and is excluded from `npm test`.

## Seeing the work

The Mac link forwards a cleaned `hq.activity` replacement frame for each visible registered main lead, department lead or Cofounder. App session matching is the same as for talk targets. T3 matches the registered thread or verified worktree ownership described above. The hook's project label does not identify a lead.

At HQ and on its project floor, a linked lead's plate shows **editing hero.tsx**, **reading README.md**, **running tests**, or **using <tool>**. File summaries keep only the basename. Bash summaries keep only the first command word; npm/node/pytest/python summaries that contain a simple test marker say “running tests”. A first-word-only hook summary cannot establish that npm is testing. Stop clears the activity. After two minutes without fresh activity, the office returns to the registry status. Frames coalesce to the latest state at most once per lead per second.

SubagentStart adds a helper bot labelled with its agent type (or “Helper”), and SubagentStop removes it. A lead has at most eight subagents. The link refreshes helper presence once a minute while clearing tool lines that have had no activity for two minutes. Missing stops expire after 30 minutes; Stop and SessionStart clear the parent's helpers. Harness presence workers show their title and last-tool activity, or working/idle status. Each live factory run gets its own existing factory-machine prop with its title and progress plate. Live task boards use the same lead and helper data. Plates retain the existing close-up size cap and yield to lead plates and other helper plates.

Presence records are live only while the process is alive. When `pidStartedAt` is present, the link also compares it to `LC_ALL=C ps -o lstart= -p <pid>`; a reused process ID, failed lookup or mismatch removes that run. Older records without a start time retain their process-alive check. `running` and `busy` map to the existing “working” status; `idle` clears any old last-tool line. Worker identities are opaque hashes of the run record, not process IDs.

The owner and HQ managers see activity and helper progress at HQ. On project floors only the owner receives doing lines. Coworkers (including managers visiting a project floor) receive watch-only helper bodies and titles, without doing lines; this grants no chat, command or approval rights.

Only the admitted Mac link node can send activity. Activity is held in memory and discarded on disconnect/revoke; it is not persisted or replayed. The activity frame contains a project/department target (or Cofounder), a bounded display line and opaque helper hashes/titles. Paths, working directories, native session IDs, raw agent IDs, process IDs, command arguments, prompts and hook replies never enter this feed. Explicit replies to office messages still use the separate owner-only talk relay. Existing snapshot matching metadata remains as documented above.

## Portfolio


HQ has up to six project areas with dashed owner-colour borders, low project signs, a large CEO desk and smaller department desks with front plaques. Each area has a 1.9 m task-board easel at its edge. Open-floor desks, pod furniture and their hanging signs are hidden while on HQ and restored on leaving. The north portfolio wall uses four large project columns at most, with a “+N more” label for the remaining projects; the readable portfolio window lists them all. Each column shows the main lead’s status and latest tool label when available, a reported blocker or “None reported”, and the project’s total needs count with the first available item for the owner. Blockers come from T3 thread waits, paused or failed runs, and harness registration receipts. Main leads are labelled “CEO”. Default department lead titles are shortened to the department name, while custom titles remain. The readable portfolio and /lite show the same signals. The furnished areas have personal-agent characters at their CEO and department desks, with the owner’s colour, role outfit, floor ring and one two-line nameplate. Linked leads use the status published for their transport. Use E or tap a board to read the same text in a window that fits a phone. The existing meeting room is the pitch room and the gong stays in place.

The pitch room shows the owner's selected Mac-linked pitch. Managers can inspect it and its images while on HQ, but cannot give verdicts. Only the signed-in owner can send verdicts, through the existing Mac link. The link writes bounded, private `.agent-office/pitch-feedback.json`; a fresh snapshot supplies the saved stamp. Managers and coworkers cannot submit reviews. Ordinary-floor pitch access remains owner-only. HQ chat is labelled with the sender's account name and reaches only current HQ occupants; it is not saved in building-wide chat history. Worker spawning, station prompts, meetings and queue execution are blocked on HQ for everyone. Manager access grants no merge, publish or spending approval.

Use the elevator or the `/lite` floor picker to reach the work shortcuts on a repository floor. HQ’s shortcuts lead to the portfolio and linked work.

## Saved owner colours

At startup, the office imports saved account colours from `cubbies.json` into `owner-appearance.json` in the server data directory. The new file is private and keyed by account. The old file stays in place. Accounts without a saved colour use their stable default.

The import uses each account’s first valid saved colour. On upgrade, the office also repairs a saved fallback when the earlier import took its default from a row without a valid colour. Explicit choices and valid first swatches take precedence, including when they match the account default. A repair records where the colour came from and preserves the held-message links.

If `owner-appearance.json` contains invalid JSON, an invalid account mapping, or damaged account rows, the office keeps a private `owner-appearance.json.bad-*` copy before writing the repair. The repair preserves recorded choices and fills missing accounts from the legacy file. Later startups reuse the repaired record.

If the old file is missing or malformed, the office starts with the colours it already has. Invalid JSON or an invalid record list logs a warning. Restore a readable `cubbies.json` and restart to retry the import.

Held messages from retired rooms follow the linked main lead on their original floor. They stay waiting while the project is unlinked or its Mac is offline, subject to the normal expiry.

## Live helpers, tasks and needs

The local connector reads AgentHarness presence records from `~/Library/Application Support/AgentHarness/runs`. A record counts only while its process is alive and its folder is an exact Git worktree root of a visible registered local project. A cleaned optional `lead` identifies the registered CEO or department lead. For T3, the link also matches an exact Git-verified worker root to the thread that owns it, and sends only the department position. Project helpers without a department assignment stay with the project’s CEO. Workers without a matching lead or project desk do not appear on HQ. Presence status and last-tool summaries provide worker progress; they never infer lead activity. Mac-linked lead plates use the hook activity described below, falling back to registry status.

HQ helpers use the owner's trim and carry smaller task-title plates overhead. CEO helpers stand beside their desk and department helpers behind their lead. Helper plates hide where their projected screen boxes overlap an HQ status card or lead plate, and return when the view clears. Close-up HQ plates are capped at 1.3 times their projected size at 3 m, with an additional phone-width fit. Linked leads show each live helper beside its desk. A helper appears at most once per floor: at its HQ desk on HQ, and beside its linked lead on the project floor. Task boards show live worker titles, providers and branch short names, newest first, up to five rows plus “+N more”. E opens the same rows in a readable window.

The connector also reads `needs.json` from `~/Library/Application Support/AgentHarness` by default, or from `~/Library/Application Support/HarnessNext` with the registry switch active. The read-only publication is limited to 64 KB. It matches project paths as the lead registry does and never opens the publication's source files or other repositories' Markdown. Missing data adds nothing; malformed data adds nothing and reports a quiet connector error. An unknown count stays unknown. The Office never interprets these lines as approval.

Each T3 lead raises its own hand for its pending requests. The main lead also raises its hand for positive project needs from the health check. When the project publication is stale, the hand is dimmed and the count shows the observation time. The owner can see the first line by aiming at the lead and read the published lines by pressing E. Managers receive the count and observation age. Leads that are actively working have a subtle owner-colour halo at HQ and on their project floor.

These signals also appear on the linked project floor and through the HQ entry in `/lite`. Only the HQ owner and allowed managers receive this additional data. T3 handles phone alerts for its question cards.

When an already-linked project floor detects a merged PR, its existing merge gong event also rings HQ's gong and shows “<Project>: PR #N merged” to current HQ viewers. Each PR rings once; HQ adds no GitHub polling.

## Pitch room brief, directions and costs

On HQ or your linked project floor, press **E** at the pitch table. Choose the project and then Marketing, Design, Product, Growth/Sales or Support. Only registered department leads can be selected. A missing lead displays “Ask <project> lead to add a <Dept> lead”; the Office never creates one here. The registered lead's figure walks from the elevator to the table and opens the existing chat beside it. Reduced motion places the figure at the table immediately. Closing any window with **✕** or **Esc** returns directly to mouse-look.

The kickoff asks that department lead three to five brief questions through the existing `lead.send` relay. The lead publishes `.agent-office/pitch.json` in its project folder. Existing piece fields remain unchanged; these fields are additive:

```json
{
  "department": "Marketing",
  "lead": "Marketing lead",
  "status": "building",
  "version": "v1",
  "brief": {
    "title": "Launch brief",
    "audience": "Parents",
    "goal": "Start a trial",
    "constraints": ["Use existing assets"]
  },
  "directions": [
    { "id": "gallery", "title": "Gallery", "summary": "A calm product walkthrough", "image": "pitch/gallery.png" },
    { "id": "story", "title": "Story", "summary": "Follow a family through its week" }
  ],
  "budget": { "session": 10 },
  "costs": [
    { "id": "render-1", "tool": "Video tool", "what": "One render", "estimate": 6, "status": "asked" }
  ],
  "pieces": []
}
```

The brief appears on the whiteboard. Up to three directions appear on the glass; **E** opens the readable review list with **Pick**. Only one direction can be picked for a pitch version. The board shows the lead's phase-3 activity and helpers, and those helpers glow on the project floor while the picked pitch builds. `/lite` provides the same departments, chat, brief, directions, progress, costs and piece verdicts as a list.

Cost cards show the estimate and remaining session budget. **OK** records Jonathan’s intent and sends a request to the lead to ask Jonathan with a T3 question card. Spending requires Jonathan’s approval on that card. The office labels the cost **Asked in T3** while it waits for his answer there. **Decline** sends “Jonathan declines cost <id>”. OK reserves the estimate immediately so another card cannot claim the same allowance. Missing budgets and estimates above the remaining amount refuse OK on the server. Reservations and choices persist in private `pitch-decisions.json` on the Office server and survive omitted publication rows and reconnects. Check a failed or unanswered turn with the lead before publishing a new pitch version.

Only the lead writes `status: "spent"` and optional `spent` USD on a cost. The board reports actual spent, reserved and remaining amounts. Publishing `spent` releases the card’s unused reservation. Keep stable cost IDs within a pitch version and publish actual spend before asking for more paid calls. The Office never invokes paid generation. Delivery remains versioned links and a PR. Ask Jonathan in the lead’s thread before merging or publishing.

The local reader and snapshot/browser boundaries cap directions at three, costs at 24, title/audience/goal at 120/300/300 characters, constraints at eight 200-character lines, summaries at 600, cost tool/description at 80/300, and each USD value at 1,000,000. Nonfinite, negative and string USD values are dropped; malformed and duplicate IDs, arbitrary fields and unsafe image paths are dropped. Direction images share the existing total image and byte budgets with pieces.

A `ready` publication sends the owner one “Pitch ready: <project> <department>” alert per pitch version, retained across server restarts. **Go there** enters the HQ pitch room and selects that project. The room dims and the spotlight follows the registered lead through the existing gallery pieces. Managers inspect the HQ pitch read-only; coworkers receive none of this private publication. Start, Pick, OK, Decline and verdicts require the owner account on the server.

In the manager’s `/lite` pitch list, **Open / large view** opens the piece and shows its saved verdict or who still needs to decide. Read-only cost cards show **Asked in T3** and identify the owner as the person who can answer.

**Live site frame.** On desktop, the home-page piece plays live on the wall screen through the TV's CSS3D technique, in a sandboxed iframe (`allow-scripts allow-same-origin allow-forms`: no top navigation, popups, downloads or device access, and no referrer). Only `https` URLs without credentials play. The published screenshot stays on the wall until the page loads, and remains if the site refuses to be framed. On phones and with reduced motion, the wall keeps the screenshot and the review keeps **Open site**.

## Owner staging checks

On the configured Mac with T3 running and an existing Office T3 grant, build and run:

```sh
npm ci
npx vite build --configLoader runner
npm run build:server
node --import tsx tests/e2e/owner-staging.mjs
```

The manual suite verifies the owner leads and desktop chat, pending questions and hands, Studio kickoff, Mac plan limits, the portfolio, `/lite`, and the repository floors. It uses the installed AgentHarness B9 implementation and two disposable local Office accounts. The staging Office seeds a synthetic email and simulates the Access assertion on the pairing request for Studio's identity gate. Browsers sign in with local passwords. `CHROME_BIN` can point to another Chromium executable. Set `OFFICE_STAGE_CASE=4` to run only Studio, or list any scenario numbers from 1 to 8 separated by commas.

The Office data, Mac link home, registry, repository checkouts and fake GitHub remote live in a temporary directory. The report and 400px and 1280px screenshots go under `.paradev/shots-e2e-owner/`. Real lead threads contribute read-only status. The harness uses the installed T3 CLI to register disposable projects for chat and Studio. The loopback relay creates each thread idle via T3 MCP and reads back `approval-required` before it permits a prompt. The report records the verified modes and uses fixed codes and messages for AgentHarness B9 failures. Set `OFFICE_STAGE_HARNESS_CODE` to an AgentHarness checkout to test its B9 source in the temporary home. Plan limits use the existing Claude, Codex and Kimi homes with file writes to the real home blocked for CLI readers. Staleness is checked after stopping the test link and advancing the browser clock.

Normal exit, Ctrl-C and SIGTERM share cleanup. The harness stops its local processes, archives its disposable threads and removes their T3 projects and workspace. If cleanup fails, the harness prints the path to its retained manifest and records it in `report.json`. Run this command on the same Mac with the same `TMPDIR` after the original run exits.

```sh
node --import tsx tests/e2e/owner-staging.mjs --cleanup /path/to/office-owner-e2e-run.cleanup.json
```
