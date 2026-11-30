# Satellites and CI evidence

## Whole-Mac HQ connection

Owners connect their Mac with `agent-office link <office-url>`, open the printed approval link while signed in as the HQ owner, and choose Approve. The harness LaunchAgent uses `link <office-url> --run` with the saved private token. One link publishes up to 12 visible local projects and 64 scoped live workers, registry-based lead statuses, needs, pitches and draft boards; hidden, archived and remote-only projects are excluded. Managers cannot approve or revoke links. See [Mac linking and privacy](hq.md#link-your-mac).

## Satellite presence

`agent-office join <office-url>` reports a registered machine’s connectivity and installed agent CLIs. This ordinary satellite join stays supported because the Satellites wall still uses it. It does not inspect local workspaces, sessions or transcripts, or dispatch local agents. Installed CLIs do not prove sign-in or subscription readiness.

### Existing Cloudflare Access login

For an office behind Cloudflare Access, first authenticate through the existing account and application policy:

```sh
cloudflared access login --quiet https://office.example
agent-office join https://office.example --cloudflare-access
```

The foreground client reads the application-specific cache through `cloudflared access token --app`, captures the result in memory, and sends it as `CF-Access-Token` with the node credential in the Authorization header. It does not log either credential, follow WebSocket redirects, invoke login itself or silently rotate credentials. The existing node invite is still required; Access authentication does not create an Office browser session or execution capability. The Access token's expiry ends the connection visibly; repeat the normal login and restart join. No public bypass, service credential or policy change is introduced.

An Office restart, connection failure or temporary handshake failure retries with the same in-memory credentials after 1, 2, 4, 8, 16, then at most 30 seconds between attempts. A successful connection resets the delay. Retryable HTTP responses are 500, 502, 503 and 504, plus Cloudflare's origin failure/unavailable/timeout responses 520–524. These responses do not establish that authentication expired. HTTP 401/403 and all redirects stop with an authorization/redirect diagnostic; other HTTP failures stop for configuration review. Redirect destinations and response bodies are never logged or followed. Ctrl-C stops an open connection, pending handshake or reconnect wait. Credential expiry still stops retries and requires normal login; the client never reads a replacement token automatically.

This is an interactive user CLI connection, not an unattended service authentication solution. Cloudflare validates the application's token at the edge; the client's expiry parsing is only a stop timer. See [Cloudflare's CLI authentication documentation](https://developers.cloudflare.com/cloudflare-one/tutorials/cli/). The bridge does not bypass or alter any Access policies.

## Linked agents

Linked leads appear at HQ and near the entrance to their project floor. Coworkers see names, statuses and helper titles. The owner can talk to their leads from either floor or through **Leads** in `/lite`. Managers can send held messages from HQ. See [HQ setup and privacy](hq.md).

Personal leads wear their saved account colour on a role-specific garment. Codex and Kimi helpers have cream bodies and provider badges. The floor ring and two-line nameplate carry the owner colour in HQ, project floors and Studio. See [saved owner colours](hq.md#saved-owner-colours).

## Draft floors (preview)

Use **New project** while signed in through Cloudflare as the HQ owner. The linked Mac creates the checkout and Studio lead; the VPS stores only private floor metadata. `AGENT_OFFICE_PROJECT_STARTERS`, `AGENT_OFFICE_KICKOFF_REMOTE` and `AGENT_OFFICE_KICKOFF_ORG` are inert and named in a startup notice when set. Existing `<dataDir>/drafts/<id>` folders are ignored and each is named in one startup log line for admin cleanup; nothing deletes them automatically. Existing private floor records and public Design books remain readable. At the old Studio table, E says “This draft predates the Mac Studio; start a New project”.

Only the owner sees the draft in the elevator, welcome or floor view. Other accounts (including admins) cannot ride there, arrive with `?floor=`, remove it or fetch its project files. Private locations are removed from the people list, and draft checkouts are excluded from the shared hygiene report. `AGENT_OFFICE_CUBBIES=1` enables the read path for private drafts created before Mac Studio. Server workers, board agents, meetings and queue hiring stay idle on drafts; work runs on the owner's computer.

After **New project** creates the draft, the server returns its floor in `project.result`. The 3D client rides the elevator. Both 3D and lite use `floor.go`, which checks visibility before arrival.

Existing draft rooms and boards remain readable. Studio and Open floor run on the linked Mac. Publish boards from the connected project's local `.agent-office/draft.json`:

```json
{
  "decisions": ["Keep the first release small"],
  "plan": ["Review the first screen"],
  "ideas": [{ "id": "first-visit", "title": "A calm first visit", "note": "One clear next step", "image": "design/idea.png" }],
  "screens": [{ "id": "welcome", "title": "Welcome", "status": "review", "note": "Review the main action", "image": "design/welcome.webp" }],
  "brand": { "name": "Project", "tagline": "A short promise", "colors": ["#336699"] }
}
```

The connector reads this explicit JSON file (at most 64 KiB) without following symlinks. Decisions and plan have at most 16 lines of 300 characters each. Ideas have at most 16 cards; screens have at most 24 with status `sketch`, `review` or `approved`. Each card has a title (120 characters), optional note (400 characters), and a stable `id` of up to 64 letters, digits, underscores or hyphens. Omitted IDs are derived from titles; supply IDs to preserve feedback when renaming a card. Brand name and tagline are optional (80 and 200 characters); colors are at most six `#rrggbb` values. Text is cleaned and unknown fields are discarded.

Place design files in `<project>/.agent-office/design/` and reference them as `"image": "design/<file>"`. Only regular files beneath that folder are read: no symlinked files or folders, traversal paths or files larger than 2 MiB or images above 16 million pixels. Oversize images show as text cards. Up to 16 images are published per board. The file contents determine the type, regardless of extension: PNG, JPEG and still WebP are supported. The connector strips PNG ancillary metadata, JPEG APP1–APP15 and comments, and WebP EXIF, XMP and ICC profiles before calculating the SHA-256 hash and dimensions. Paths and original image bytes stay on the computer. Cleaned images travel in ordered chunks of at most 48 KiB of base64, retrying transport backpressure, and resend on reconnect or when removed bytes are referenced again.

The office keeps boards and images in private memory only, including while the computer sleeps. Images are served only to the signed-in draft owner at `/api/drafts/<floorId>/images/<hash>` with `private, no-store`, `nosniff` and a restrictive content policy. Other accounts receive the same 404 as a missing image. Images disappear when removed from the latest board or after successful Open floor. Restarting the office clears them until the connector republishes.

### Card feedback

The signed-in HQ owner sends feedback over the existing `lead.send` relay, with structured review fields. The authenticated Mac link resolves the registered local project, checks that the card still exists, atomically saves `.agent-office/feedback.json` with mode `0600`, then notifies the lead through its normal queue. Managers and coworkers are refused before any frame is sent. No browser key or device approval is involved.

Notes are bounded to 1,000 characters, 20 per card and 16 KiB aggregate feedback. A full board or unsafe file path leaves files unchanged. Persisted request IDs reject duplicates. The board shows saved notes only when the Mac publishes them back; decisions still update when the lead writes the board. A busy lead can read the saved feedback while its notification waits in the ordinary talk queue. Feedback never grants tool permissions, spending or publishing approval.

### Design board

On the owner's draft the north wall keeps **📝 Decisions**, **🗺️ Plan** and **🖼️ Screens**, and a **💡 Ideas** board covers the Services board on the east wall, beside the **🎨 Brand wall**. Ideas and Screens show cards three across and two down: each card's design image as a thumbnail (or its words when it has none, or its image won't load), its title, a screen's status chip and a 💬 count once it has feedback. With more than six, the last place says “+N more” and opens the first card that didn't fit; ‹ › in the card window step through the whole board.

Aim at a card and press **E** for its image, title, status, note and feedback. Studio offers **👍**, **👎**, **Approve** for screens and **Change this…**; older boards have **Send feedback** when their project has a linked lead. The owner account authorizes each review. Saved feedback returns through the Mac snapshot. Offline feedback is disabled. ✕ or Esc returns straight to mouse-look.

On `/lite`, **🧩 Draft board** appears on your own draft floor. It lists the ideas and screens with their thumbnails, and tapping one opens the same card window, feedback included.

The page loads each image from `/api/drafts/<floorId>/images/<hash>` with its own session cookie, checks the 16-million-pixel limit before fetching, and keeps at most 24 decoded bitmaps by floor and hash in a least-recently-used cache. Eviction closes the bitmap. Removing a card or leaving the draft floor closes its cached images and cancels pending loads. The Studio keeps its images until you leave for the public floor. Image fetches require the owner account. `tests/design-board-ui.mjs` covers the wall, the card window, account-based feedback and the phone, using generated PNGs and no server.

### Open floor

**Open floor** runs on the Mac after the owner confirms the exact project name. The link uses the shared `kickoffDocuments` export for README, brief, plan, feedback, design system/tokens and approved screen files, commits those explicit paths, then creates the private repository through the Mac’s GitHub sign-in. The lights come on row by row, the covers lift and the boards fade in Studio before the owner arrives on the public floor and hears the gong. The public floor keeps the Design book and brand poster and gets the **New** badge. See [Studio and Open floor](hq.md#new-projects-and-add-your-project) for failure and retry behavior.

## Existing CI runs, one watcher

Open **CI evidence** in a PR or a queue record with an associated PR, in either the 3D office or lite view. The server takes the repository and exact head SHA from the existing PR board; it does not accept a browser-supplied repository or command. A changed head requires reopening the panel.

The panel reads existing GitHub Actions run metadata. It retains run ID, attempt, status, conclusion and link, and filters out runs whose reported head differs. A matching Actions head does **not** attest a custom checkout, PR merge checkout, runtime inputs, environment or target. Configuration association therefore remains **incomplete**. No result is advertised as candidate verification or release, and no equivalence is inferred between different runs/configurations.

Concurrent readers of the same repository and exact source SHA reuse one request and a one-minute cooldown. **Watch this run** atomically assigns one browser session to that exact run and attempt. Another viewer reuses its result. The lease lasts 150 seconds and is renewed by the open panel every 30 seconds. Only its owner can renew/release it; expiry, floor exit, browser disconnect or closing the panel releases ownership. A rerun's new attempt is a different identity. Completed runs end their watch and remain available as evidence; the owner receives a completion toast.

Only watched runs keep the shared one-minute poller active. Evidence and leases are in-memory metadata attached to existing PRs, not a new task backlog, and reset on server restart. GitHub read errors retain earlier evidence with a visible error and original read time. The server's existing `gh` account needs Actions read access. No logs or artifact bodies are fetched.

There are no dispatch, retry, cancellation, merge or deploy controls here. The controls coordinate readers inside this Office process; they cannot prevent independent agents or other Office instances from launching CI. Project pre-merge and exact-commit release gates still apply.

## Pitch gallery (step 1)

A lead on the linked Mac can publish `.agent-office/pitch.json` in its registered project folder. The Mac link reads this explicit file on its normal snapshot cycle. For example:

```json
{
  "department": "Marketing",
  "lead": "Plimbo Marketing lead",
  "status": "ready",
  "version": "v3",
  "pieces": [
    { "id": "home", "kind": "site", "title": "Home page", "url": "https://example.com/", "image": "pitch/home.png", "notes": ["Review the main promise"] },
    { "id": "video", "kind": "video", "title": "Explainer", "youtube": "dQw4w9WgXcQ", "image": "pitch/poster.png" },
    { "id": "slides", "kind": "slides", "title": "Launch deck", "images": ["pitch/slide-1.png", "pitch/slide-2.png"] },
    { "id": "ads", "kind": "ads", "title": "Ads", "images": ["pitch/ad-1.png", "pitch/ad-2.png"] }
  ]
}
```

The file is limited to 64 KiB. IDs must match `[\w-]{1,64}`; there is at most one piece of each kind, four pieces total, 24 slide images and eight ad images. Images must be PNG, JPEG or WebP under `.agent-office/pitch/`, with regular directories and no symlinks or traversal. The existing design-image checks strip metadata, cap files at 2 MiB and decoded dimensions at 16 megapixels, then transfer cleaned bytes over the same chunked channel. The server announces an image only after its complete hash, format and dimensions have been checked. Pitch images have a 32 MiB cleaned-file byte budget per owner across Mac publications, including the decoded byte size of in-flight base64 chunks; an image exceeding the budget is omitted while earlier images remain. Pitch image access requires a current admitted Mac publication.

On matching project floors, only the signed-in HQ owner receives the linked Mac's pitch, image URLs, verdicts and lead replies. An explicitly configured [private HQ](hq.md) also shows the owner's pitch and images to allowed managers on HQ, read-only; lead replies stay owner-only. The freshest Mac link supplies linked pitches, and each publication scopes access to its images. A server restart waits for a fresh computer snapshot; verdicts persist on the computer.

`building` puts a status pill beside the meeting-room door. `ready` displays a home-page screenshot on the wall, a video screen, a slide easel and ad cards on the existing table. Entering the room eases down the owner's lighting and brings up up to four warm lights without shadows. The owner’s back-wall board shows the pitch’s building or ready state; other accounts keep the normal meeting board. The door, seats and existing meeting board keep their original interactions. Press **E** on a piece for its large view; slides have previous/next controls. **✕** and **Esc** return to mouse-look. `/lite` lists the same pieces with large views and verdict controls.

**Approve**, **Change…** and **Drop** apply to a piece; one verdict covers the entire ads set. Change requires a note, at most 1,000 characters. The signed-in HQ owner sends the review through the same `lead.send` frame used by chat and Studio feedback. The admitted Mac link resolves the publishing project, validates piece/version, rejects duplicate request IDs and atomically writes mode-`0600` `.agent-office/pitch-feedback.json`. The file records `source: "office-link"` and the owner attribution; old signature-only rows are ignored. Stamps come from the Mac's next snapshot. Increment `version` for a fresh review. Reviews never authorize merges, publishing or spending. Lead notifications use the normal private talk queue and replies remain owner-only.

Home-page links accept HTTPS only, without credentials, and open with no opener or referrer. On desktop the wall plays the https page live in a sandboxed frame, falling back to the published screenshot (see [HQ](hq.md)). YouTube videos use the existing TV embed/player path only while the owner is inside the ready room; leaving removes the iframe. A video without a YouTube ID keeps its poster and the “▶ opens on your computer” note. The live-site frame uses `sandbox="allow-scripts allow-same-origin allow-forms"` (the framed site keeps only its own origin, never the office's) and `referrerpolicy="no-referrer"`, with no popups, downloads or top navigation; an iframe load event alone cannot establish that a site accepted framing, so the screenshot stays until it loads.
