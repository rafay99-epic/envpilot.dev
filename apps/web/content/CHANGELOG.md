<!--
  Envpilot changelog. ONE file, newest entry first.

  Entries are separated by an "entry" HTML comment on its own line, and each
  carries YAML frontmatter validated by changelogFrontmatterSchema
  (apps/web/src/lib/changelog-schema.ts). A malformed entry is dropped and
  logged at build time, so a typo cannot silently disappear from the page.

  The body is MDX and renders through the same pipeline as the blog and
  docs: remark-gfm, rehype-pretty-code and the shared docsComponents.
  Anything valid in a blog post is valid here.

  To add a release: add a new block directly below this comment.
-->

<!-- entry -->
---
title: Values reach your app intact from the VS Code extension
version: v1.17.5
date: 2027-01-02
types: [fix, security, improvement]
---

JSON, Windows paths and one-line PEM keys used to reach your app with extra backslashes. They now arrive exactly as you saved them. In Next.js, Vite and Bun projects, a password containing `$` also survives.

- **A variable's description can no longer add variables.** Every line of it is now a comment.
- **Losing access removes synced files even with automatic sync off**, or while the window sits in the background. Files you edited are kept.
- **Secret files follow the server.** New versions replace old copies, deleted files are removed, and a folder linked to several environments gets the files of all of them.
- **Automatic sync only writes to folders you have open.** Files written elsewhere are removed when VS Code closes.
- **Every open window notices** when you switch account or sign out.
- **The commit guard only acts in repositories with a linked folder.** It also catches names like `.env-local`, and says so when a repository manages its own hooks.
- **Crash reports contain only our own errors**, without your machine name or other extensions' output.

<!-- entry -->
---
title: The VS Code extension stops removing files it should keep
version: v1.17.4
date: 2027-01-02
types: [fix, security]
---

Switching accounts in the VS Code extension used to unlink the other account's projects and delete their files. Unlinking a project on one machine did the same on your other machines. Both now affect only the account or machine you chose.

- **Links no longer end after 30 days of normal use.** They renew while you use VS Code, and end after 30 days without it.
- **Merge keeps your own variables.** They stay on every sync, and when VS Code closes or you unlink the project.
- **A secret file you already had is left alone.** The extension said it would not overwrite it, then deleted it when VS Code closed.
- **Unlinking a parent folder leaves a nested project's files in place.**
- **Signing out removes that account's synced files.** They come back when you sign in again.
- **A revoked file that cannot be deleted is named.** The extension used to report it as removed. It now keeps trying.
- **A newly linked folder always gets its first sync.** Sometimes the extension said it was linked but wrote no file.

<!-- entry -->
---
title: Clearer docs on agent requests and where Docker fits
version: v1.76.5
date: 2027-01-02
types: [fix]
---

An agent no longer files variable requests, but its write into a protected environment still becomes a change request. The docs now keep the two apart. The architecture page lists the Docker image and the JetBrains plugin, and the security page says how to end an MCP connection. On the home page, `/mcp` is marked as a command you type inside Claude Code.

<!-- entry -->
---
title: MCP instructions now match how you connect
version: v1.76.4
date: 2027-01-02
types: [fix]
---

The MCP server takes a sign-in, not an API key. Our home page and the blog post about Claude Code still showed the old key, which the server rejects, so following them ended in an error. Both now show the working setup: add `https://www.envpilot.dev/api/mcp` with no header, then sign in.

The docs now agree with that on every page. An agent works under your role, so it can write if you can, and it no longer files variable requests. If your client still has an `envpk_` key, follow [Moving from an API key](https://docs.envpilot.dev/mcp/setup#moving-from-an-api-key).

<!-- entry -->
---
title: What envpilot run keeps on disk, said correctly
version: v1.76.3
date: 2027-01-01
types: [fix]
---

Our home page, a comparison page, three blog posts and a guide said or implied that `envpilot run` leaves nothing on disk. It writes no `.env` to your project, but by default the CLI keeps a decrypted copy in its own cache folder, which only your user can read. The pages now say so. Pass `--no-cache` to save no copy, and run `envpilot logout` to delete earlier ones.

<!-- entry -->
---
title: The CLI no longer freezes in a terminal without a width
version: v1.27.1
date: 2027-01-01
types: [fix]
---

Some automated tools run commands in a terminal that reports a width of zero. Any CLI command that showed a spinner froze there and kept a processor core busy. It now finishes as usual.

<!-- entry -->
---
title: Start a new project with one command
version: v1.27.0
date: 2027-01-01
types: [feature, improvement]
---

CLI 1.27.0. In a project you have not used before, run the command you wanted in the first place:

```bash
envpilot run -- bun run dev
```

- **It asks once per project.** If you are signed out, it signs you in. If the folder is not connected, it asks which project it is, with the one named like the folder already highlighted. Then your command starts. One sign-in covers every project on your computer.
- `pull`, `push` and `secrets` connect a new folder the same way.
- **When your session ends**, a command that talks to Envpilot offers to sign you in and then finishes what you asked for. It says when you signed in and last used it, and keeps your active organization and project.
- Scripts and CI are never asked. They get the same errors and exit codes as before.
- As before, `run` keeps a decrypted copy of your variables in the `run-cache` folder next to the CLI's config file. Pass `--no-cache` to keep it off disk.

<!-- entry -->
---
title: The CLI finishes sooner and --no-cache leaves nothing behind
version: v1.26.1
date: 2026-12-31
types: [fix, security]
---

- `envpilot run --no-cache` and `envpilot export --no-cache` no longer save a decrypted copy of your secrets on disk. They fetched fresh values but still wrote the copy. If you used the flag on a shared machine or a long-lived CI runner, run `envpilot logout` there once to delete old copies.
- Commands that talk to the server exit as soon as they are done. They used to wait for our error reporting service first, about half a second in our test.
- The help and docs now say where `envpilot run` keeps its cache, and that it holds decrypted values.

<!-- entry -->
---
title: A clearer CLI that no longer needs Node.js
version: v1.26.0
date: 2026-12-27
types: [feature, improvement, fix, security]
---

CLI 1.26.0 is one big update. If your scripts use the CLI, two things changed for them: masked values look different, and a command that did nothing now fails instead of reporting success.

**A new home screen.** Run `envpilot` on its own. It shows this folder's project, whether your `.env` file matches Envpilot, and what you can do next.

**No Node.js needed.** The CLI also comes as one file for macOS, Linux and Windows, and Homebrew installs that one. `npm install -g @envpilot/cli` still works. See [Install the CLI](https://docs.envpilot.dev/cli/overview#install).

```bash
curl -fsSL https://www.envpilot.dev/install.sh | sh
```

**Safer for scripts and AI agents**

- A command that needs an answer no longer hangs when there is no terminal. It stops and names the flag to pass, with its own [exit code](https://docs.envpilot.dev/cli/ci#exit-codes).
- `--json` works on every command that reads something, and prints JSON even for an error or an empty list. See [JSON output](https://docs.envpilot.dev/cli/ci#json-output).
- Running several commands at once no longer signs you out, and a finished command always exits.
- `secrets rm` without `--yes`, `push` with nothing valid to push, and `pull --all` with a failed project used to report success. Now they fail.
- Masked values show only how long a value is, not its first and last characters.

**Fewer surprises**

- A mistyped environment is refused instead of breaking the folder, and a mistyped project or organization lists the ones you have.
- `list` and `usage` use your active organization and project. `-o` and `-p` also take the short name from the URL.
- `switch environment staging`, `switch project api` and `switch org acme` work.
- A bare "Server Error" now says what to do and gives the request number.

<!-- entry -->
---
title: A refusal now tells you why
version: v1.76.1
date: 2026-12-24
types: [fix]
---

- When your role does not allow something, the dashboard, CLI and editor plugins now show the reason. Many of these used to say only "Server Error".
- A change request that was approved no longer warns that its target changed after it was filed.

<!-- entry -->
---
title: Your agent gets the tools your role allows
version: v1.76.0
date: 2026-12-24
types: [feature, security]
---

The MCP server now shows each person the tools their role can use, and it can do much more of the day-to-day work.

- **Tools by role.** A viewer's agent can only read. A developer's can add things in development but has no tool to delete variables or publish pages. Project managers and owners get everything. Custom roles work the same way.
- **Upload a whole `.env`** in one call, change files, accounts and project details, and publish the pages you wrote.
- **Delete safely.** Deleting moves things to the trash, and the agent can restore them for 7 days. It cannot empty the trash or delete a project.
- Changes to a protected environment still wait for a second person, and an agent can never approve them.
- **Fixed:** the trash, and deleting or restoring by id, now respect the environments a person is limited to.

Reconnect your MCP client to see the new list. Details: [Tools by role](https://docs.envpilot.dev/mcp/tools#tools-by-role).

<!-- entry -->
---
title: New git worktrees get their secrets by themselves
version: v1.25.0
date: 2026-12-23
types: [feature]
---

CLI 1.25.0. If you run several agents or branches at once, each in its own worktree, you no longer set up secrets in every folder.

- Link the repo once with `envpilot init`. Every new worktree then starts with its `.env.local` in place. For a repo you linked before, run `envpilot doctor --fix` once.
- `pull`, `push` and `run` now work in any worktree, using the link in your main folder.
- Production secrets are never downloaded by themselves.

<!-- entry -->
---
title: Every variable on one page
version: v1.75.0
date: 2026-12-23
types: [feature]
---

The **Variables** page in the sidebar now lists every variable you can see, across all your projects, with a **Used in** column. A variable in one project shows that project's name. A shared one shows how many projects read it: click it for the names, and to see which projects use their own value instead.

- Filter by project, environment or tag, or show only **Shared** variables or the ones in **One project**. Filters and search now cover the whole list, not just the part that had loaded.
- **Add Variable** works from here: pick a project, then share it with more if you like.
- Edit or delete a shared variable here and it changes for every project. Filter to one project first to change it only there.

<!-- entry -->
---
title: Create projects from the terminal and from AI agents
version: v1.74.0
date: 2026-12-23
types: [feature]
---

You no longer need the dashboard to start a project.

- **CLI 1.24.0:** `envpilot projects create "My App"` creates the project and links the folder you are in. Add `--json` for scripts and agents: it never stops to ask a question.
- **MCP:** the new `envpilot_create_project` tool lets a signed-in agent create one.

Both follow the same rules as **New Project**: your role must allow it, your plan's project limit applies, and the slug is made from the name unless you choose one.

<!-- entry -->
---
title: Stronger checks on who is making a request
version: v1.73.1
date: 2026-12-23
types: [security]
---

Every request to Envpilot now takes the acting person from their verified session, never from the request itself.

- Your profile email is always read from your sign-in provider.
- Organization details, member lists, dashboard numbers and usage are only returned to members of that organization.
- Granting, changing or revoking access to a shared account is always done, and recorded, as the signed-in person.
- One-time codes for secret links are created on the server and only ever leave by email.

<!-- entry -->
---
title: Share one variable across projects from the Add drawer
version: v1.73.0
date: 2026-12-21
types: [feature]
---

The Add Variable drawer has a new **Projects** row under Environments. Leave it on the current project for a normal variable, or turn on more projects (or **All projects**, which also covers projects you create later) to share one value between them. Edit it once and every project updates.

- If a project you pick already has the key, the drawer tells you. A copy with the same value is simply merged. For a different value you choose **Keep theirs** or **Use this one**.
- Shared variables show in each project's list with an **N projects** pill. A project can keep its **Own value** for a shared key, and **Use shared value** switches it back.
- Editing a shared variable lets you save for **all projects** or **only this one**. Deleting lets you remove it from this project only, or from every project.
- The filter bar gains **Shared** and **Own value**.

This replaces the earlier shared groups, the org settings tab and the duplicate keys banner. Organizations that used shared groups keep their values: an owner runs the `consolidate-shared-variables` migration once from the admin panel. Free organizations can share up to 10 variables; Pro has no limit.

<!-- entry -->
---
title: Updated dependencies across the platform
version: v1.72.3
date: 2026-12-20
types: [improvement]
---

The web app now runs on Next.js 16.5, React 19.3 and Convex 1.52. The CLI (`1.23.3`) and VS Code extension (`1.17.3`) ship with Convex 1.52. Every other dependency is on its latest compatible release. Two small fixes ride along: the Slack and Discord options on the Integrations tab load and retry more reliably, and clearing a Mermaid diagram in a doc no longer flashes the previous one.

<!-- entry -->
---
title: The CLI no longer refuses to pull because .env.example is committed
version: v1.23.2
date: 2026-12-20
types: [fix]
---

- `envpilot pull`, `push` and `init` counted a committed `.env.example`, `.env.sample`, `.env.template` or `.env.dist` as a leaked secret and refused to run. Templates are meant to be committed and are now ignored, the same way `envpilot doctor` already treated them.
- A command that fails because the network is down or WorkOS could not be reached is no longer sent to error reporting. It is still shown to you.
- `envpilot run` with no network and an expiring session now serves your offline cache. It used to delete the cache and fail.

<!-- entry -->
---
title: The GitHub Action masks multiline secrets line by line
version: v1.2.1
date: 2026-12-20
types: [security, fix]
---

- A multiline secret such as a PEM key or service-account JSON is now masked line by line. GitHub's log masker matches one line at a time, so a step that printed it showed it in full.
- `env-file` refuses to write through a symlink and never leaves the secrets at an existing file's looser permissions.
- Each request times out after 120 seconds instead of holding the runner until the job limit.


<!-- entry -->
---
title: A pull that cannot be answered correctly now says so
version: v1.72.2
date: 2026-12-20
types: [fix]
---

- A misspelled environment such as `prod` now returns `400 UNKNOWN_ENVIRONMENT` on every `/api/v1` endpoint. It used to return an empty list, so CI deployed with no variables and a green check.
- A variable with no stored value aborts the pull instead of exporting an empty string.
- `envpilot_get_variables` returns `inaccessibleKeys`: variables that match your filters but that you have no grant to read. A short list no longer looks complete.
- Listing projects in a large organization no longer fails with `Server Error`.
- `Authorization: bearer ...` works in any casing, `?metadata_only=1` is accepted everywhere, and `?keys=,,,` means no filter instead of no results.
- Successful pulls now show up in the project audit log, not only refused ones.
- A CI key can no longer pull a project after it moved to another organization.
- If the MCP server is misconfigured, its sign-in metadata answers `503` naming what is missing instead of `404`.

<!-- entry -->
---
title: Five security fixes across MCP, rollback, user lookups and Docker
version: v1.72.1
date: 2026-12-20
types: [security, fix]
---

- An MCP write with a misspelled environment such as `Production` is now refused. Protection matching is exact, so it used to skip the change request and apply directly, landing a variable no reader could see.
- Rolling a variable back now checks that its key is not already used in the same environment by another variable, the same rule every other write follows.
- The public lookup that returned a user's profile for any email address is gone. Ownership transfer resolves the address on the server.
- A public query that listed the members of any organization, with their emails, is gone.
- The Docker image (`1.0.2`) no longer passes its own API key to your application's environment.

<!-- entry -->
---
title: Agents can manage variables, secret files and shared accounts over MCP
version: v1.72.0
date: 2026-11-01
types: [feature]
---

The MCP server now covers variables, secret files and shared accounts, not just reads and documentation drafts. Eleven new tools:

- `envpilot_create_variable` and `envpilot_update_variable` add a variable or change its value.
- `envpilot_list_files`, `envpilot_get_file` and `envpilot_upload_file` list, read and store secret files such as certificates and service-account JSON.
- `envpilot_list_accounts`, `envpilot_get_account` and `envpilot_create_account` list, read and store shared logins.
- `envpilot_list_requests` shows whether a change you proposed was applied or rejected.
- `envpilot_list_doc_drafts` lists the drafts you wrote, and `envpilot_get_doc` now reads them back, so `replace_section` edits work.
- `envpilot_list_organizations` lists your organizations and their slugs.

Every tool acts as you, under your role and environment scope, with the same plan limits as the dashboard. Values, files and credentials are encrypted before they are stored, and every value, file or credential read and every write is in the audit log. A write into a protected environment is never applied directly: it becomes a change request a second person approves. Nothing over MCP deletes. See [MCP tools](https://docs.envpilot.dev/mcp/tools).

<!-- entry -->
---
title: The MCP server signs you in with your Envpilot login
version: v1.71.0
date: 2026-11-01
types: [feature, improvement, breaking]
---

The MCP server now connects with your Envpilot login instead of an API key. Add `https://www.envpilot.dev/api/mcp` to Claude, Claude Code, Codex, Cursor or VS Code with no header and sign in when your browser opens. The connection acts as you and sees what your role sees. Setup is on the [MCP setup](https://docs.envpilot.dev/mcp/setup) page.

API keys no longer work with the MCP server. Remove the `Authorization` header from your MCP client and reconnect. The tools that needed a key, shared accounts, secret files and variable requests, are gone; use the dashboard or the CLI for those. Keys keep working for the REST API, the GitHub Action and the Docker image, and the API Keys page no longer creates MCP keys.

The MCP server also answers faster. Variable values decrypt eight at a time, one flaky vault read is retried instead of failing the whole pull, and `envpilot_search` runs as a single bounded query.

Long documentation pages work over MCP. `envpilot_get_doc` returns an outline, a single section, or up to 60,000 characters at a time with a cursor. The new `envpilot_update_doc_draft` tool appends to a draft, replaces it, or replaces one section, and every edit re-checks the whole page for credentials and injected instructions. `envpilot_create_doc` accepts `client_ref`, so a retried call returns the first page instead of a duplicate.

<!-- entry -->
---
title: Lighter public pages
version: v1.70.1
date: 2026-11-01
types: [improvement]
---

The home page, pricing, FAQ, changelog and the other public pages no longer check your session. Each visit used to make several server calls just to find out whether you were signed in. Now it makes none.

The site header always shows sign-in and get-started. If you are already signed in, sign-in takes you straight to your dashboard.

<!-- entry -->
---
title: VS Code extension 1.17.2
version: v1.17.2
date: 2026-09-24
types: [fix, security]
---

A pull that hits a decryption failure or a truncated result now stops and writes nothing. Before, the literal text `[DECRYPTION_FAILED]` could end up in your `.env`.

Choosing "Skip" when linking a directory now really skips it: the directory is not stored, so nothing overwrites your existing file later. Removing a directory or losing access deletes only files whose contents still match what Envpilot wrote, and also removes synced secret files. A sync that was already in flight can no longer write secrets back after access was revoked.

Edits to a protected file are reverted immediately instead of waiting for you to dismiss the warning. Synced files are created with owner-only permissions (0600, read-only 0400).

Token refresh reads the stored session first, so two VS Code windows no longer sign each other out. A network blip during refresh is reported as a network error instead of "Session expired". Signing in, switching accounts and signing out all go through one path that clears cached permissions.

The commit guard now works on Windows, no longer blocks `.env.example`, `.env.sample` or `.env.template`, no longer blocks removing an already-committed `.env` from the index, and only installs into `.git/hooks` (repos that manage hooks with husky are left alone). Value cloaking covers `export KEY=` and indented lines.

Removed: the dashboard panel, the `envpilot.syncInterval` setting (it did nothing) and the `Select Environments` command (it was a placeholder).

<!-- entry -->
---
title: JetBrains plugin 0.1.9
version: v0.1.9
date: 2026-09-24
types: [fix, security]
---

File drift detection now runs. It was registered under an extension point the platform does not have, so edits to synced files were never noticed. Value cloaking, the copy guard and hover now work on Windows.

"Delete unchanged pulled files when the IDE closes" is honored. Plugin updates no longer delete synced files from under a running dev server. Link state moved to the workspace file, so it is no longer written into `.idea/` where it could be committed. Existing links migrate automatically.

Requests for a variable no longer fail on submit. Sync no longer runs a full pull on every window focus when auto-sync is off.

The Convex connection sends frames in order, queues calls while offline and sends them on reconnect, re-authenticates before the token expires, and shuts down when the plugin unloads. Sign-in polling can be cancelled, a second click is ignored, and the device code is shown. The plugin update block now applies to syncing, not only to Sign In.

Secret file paths that point at `.git`, `.husky`, `.idea`, `.vscode` or an env file are rejected on both the plugin and the server.

<!-- entry -->
---
title: JetBrains plugin 0.1.8
version: v0.1.8
date: 2026-09-23
types: [fix]
---

The plugin no longer installs a JVM-wide crash handler. Before this release it reported crashes from the IDE and from other plugins (Docker, Gradle, Junie and more) as Envpilot errors, and could get in the way of those plugins' own handlers. Only errors from Envpilot's code are reported now.

Offline, timeout and expired-session failures are logged to `idea.log` instead of being sent as errors. A failed server query now carries the server's reason in the log.

<!-- entry -->
---
title: Docker image 1.0.1
version: v1.0.1
date: 2026-09-14
types: [fix, security]
---

The image now ships a CA bundle, so pulls over HTTPS work from scratch and from base images without one (`node:22-slim`, `debian:bookworm-slim`).

The floating tag is now `ghcr.io/rafay99-epic/envpilot:1`, matching the docs. `:v1` is not updated further.

Transient failures (502, 503, 504, connection errors) are retried with backoff; rate limits honor `Retry-After` as before.

`pull --out` never inherits an existing file's mode; the file is recreated at `0600`.

Secret files with an unsupported mode or a size that does not match their metadata are refused instead of written.

<!-- entry -->
---
title: Share One Variable Across Projects
version: v1.70.0
date: 2026-09-06
types: [feature]
---

A variable can now be shared with other projects. One row, one vault object, every picked project reads it, so rotating a credential is one edit instead of six.

On a project's variables page, a row whose key also exists elsewhere shows "same key in N projects". Share it from there: projects holding the same value are preselected and their copies are adopted into the shared row, projects with a different value are listed but held back. Shared rows sit pinned above the table in every project that reads them, editable in place, with the number of affected projects on every confirm button. Stop sharing in one project and the current values are copied back so its next pull is unchanged.

Safety follows the projects, not the group. You can edit a shared row only if you could edit variables in every project it reaches. If any of those projects protects an environment, the edit, and the share itself, becomes a change request for a second person to apply. Each project gets its own audit entry and notification.

Sharing is off until an owner turns it on in Organization settings, and turning it off never breaks a pull. The same settings tab lists every key that is identical across projects and merges them in one click: development and staging on the spot, production through approval, anything with a different value held back with the reason. Identity is decided by a per-organization hash written at save time, so no vault reads are needed to find duplicates. Run the `backfill-value-hashes` migration once for variables saved before this release.

The CLI, the VS Code and JetBrains extensions, the REST API, the MCP server, the GitHub Action and the Docker image receive shared rows without an update. Groups are managed under Organization settings. Shared variables are a Pro feature.

<!-- entry -->
---
title: Quieter Error Reporting Across Every Client
version: v1.68.1
date: 2026-09-05
types: [fix]
---

A pass over the Sentry inbox. The VS Code extension no longer reports crashes that belong to other extensions in the same host, and its live subscriptions recover from an expired token without logging an error on every re-run. The commit guard installs its hook in worktrees and submodules, where `.git` is a file. On the web, the sign-in links do a full page load again so the WorkOS redirect can follow, and the marketing pages run through the auth middleware so the session check no longer throws on them. The CLI reports an expired session as a plain message instead of an error, and the JetBrains plugin registers its copy guard through the editor action API, which fixes a startup exception on 2025.x IDEs.

<!-- entry -->
---
title: Review Changes From Your Phone
version: v1.68.0
date: 2026-09-05
types: [feature, improvement, fix]
---

A Slack, Discord, or email notification about a change request now links straight to that request. Open it on a phone and the review drawer is already up, with Approve and Reject pinned to the bottom of the screen instead of buried under the diff. The requests inbox stacks into cards below tablet width, and the tab and open request live in the URL, so a link you paste to a colleague lands where you were.

The dashboard is installable. Add it to your home screen from Safari or Chrome and it opens on the inbox in its own window. There is no offline cache on purpose.

Two fixes rode along. Slack and Discord messages for change requests and protection changes had no title, so a channel saw a bare `change.requested`; they now name the change and its environments. Variable request emails linked to the project page rather than the inbox, and outcome emails had no link at all.

<!-- entry -->
---
title: Protected Environments
version: v1.67.0
date: 2026-09-05
types: [feature, security]
---

Mark production (or any environment) as protected and every write into it becomes a change request that a second person applies. The new value is encrypted the moment it is proposed, the reviewer never sees plaintext, and approve applies the write in the same transaction. Requester and approver must be different people. Owners hold a break-glass override that is audited as critical and sent to the security channel.

Protection covers variables, shared accounts, and secret files, on every surface: the dashboard proposes instead of saving, `envpilot push` refuses a protected environment unless you pass `--request`, and MCP and the IDE plugins were request-only already. Turning protection off needs only the manage capability, so a plan downgrade never silently unprotects production.

Roles now carry a default environment scope. Developers see development, editors see development and staging, leads see everything. The variable, account, and file forms offer only the environments you can write to, so a scoped developer never sees production as a choice. Admins edit the defaults per role in the admin panel; a member's scope can narrow the role default but not widen it. Existing members keep the scope they had: run the `enable-role-environment-defaults` migration once from the admin panel on an existing deployment (it backfills members first, then turns the defaults on).

Two fixes rode along. The admin kill switch on a feature now applies even while tier enforcement is off, and the "Request Variables" drawer files a request instead of failing for users without the create capability.

<!-- entry -->
---
title: JetBrains Plugin Hardening
version: v0.1.6
date: 2026-09-04
types: [fix, security]
---

A full read of the JetBrains plugin turned up forty findings; this release closes them. The one that mattered most: pulled values were written to `.env` files unquoted, so a value with a newline, a `#` or a quote corrupted the file and the editor cloak only hid its first line. Values are now quoted the same way the CLI and the VS Code extension quote them, and the pull path (abort on truncation, abort on a decrypt failure, roll back on a failed write) has tests.

The rest is lifecycle and consistency work. Every coroutine scope and global editor hook now dies with the plugin, so a dynamic unload no longer leaks the copy guard or a reconnecting socket. The tool window refreshes on sign-in, sign-out and every sync instead of waiting for Refresh. The organization tier gate applies to reveal and request actions, not only to link and sync. Sync status and the sync lock are per project, so a stalled project no longer blocks or hides another. Sign-out, token refresh and account switch are serialized, and a version manifest that drops its minimum no longer leaves the plugin latched as outdated.

<!-- entry -->
---
title: JetBrains Plugin Respects the Tier Gate
version: v0.1.5
date: 2026-09-03
types: [fix]
---

The JetBrains plugin shipped without a tier gate, so turning the plugin off for an organization did nothing. `jetbrains_access` is now a feature-registry key like `extension_access` and `cli_access`: toggle it from the admin panel and the plugin stops linking and syncing, with a message saying why.

<!-- entry -->
---
title: The JetBrains Plugin Reaches the Marketplace
version: v1.66.6
date: 2026-08-31
types: [feature]
---

Envpilot 0.1.4 is live on the JetBrains Marketplace for IntelliJ IDEA, Android Studio, PyCharm, GoLand, WebStorm and the rest of the IntelliJ family. Link directories to one or more environments, pull variables and secret files with their permissions, browse organizations and projects from a tool window, request variables within your role, and switch between accounts without mixing tokens. The plugin verifier now reports zero internal API, zero scheduled-for-removal and zero deprecated usages on every supported IDE base from 2025.1 through 2026.2.

Sign-in uses the WorkOS AuthKit device flow: the IDE shows a code, your browser handles the approval, and nothing listens on a local port. Editors cloak pulled values until you reveal them for thirty seconds, the clipboard guard blocks copy and cut while values are hidden, drift is flagged before the next sync overwrites it, unchanged files are cleaned up when the IDE closes, and an optional git hook blocks `.env` commits. Each release bakes its production endpoints and version at build time, so the version lookup stays independent of the plugin descriptor APIs the platform internalized in 2026.2.

<!-- entry -->
---
title: Sign-In Redirects Survive Every Click
version: v1.66.5
date: 2026-08-29
types: [fix]
---

The sign-in and sign-up routes redirected during page render. Under Cache Components that redirect reached the browser, but client-side navigations never acted on it — clicking sign-in left users stuck on the referring page while the network tab showed clean 200s. Opening /sign-in directly always worked, which made the failure hard to pin down.

Both routes are now route handlers whose redirect is a plain HTTP 307 every navigation mode follows. Return URLs and the sign-up screen hint are unchanged.

<!-- entry -->
---
title: Envpilot Comes to JetBrains IDEs
version: v1.67.0
date: 2026-08-27
types: [feature]
---

Envpilot now works inside IntelliJ IDEA, Android Studio, WebStorm and other JetBrains IDEs. Link directories to one or more environments, pull variables and secret files, request variables within your role and environment scope, and switch between accounts. Native editor protection includes value cloaking, clipboard blocking, drift detection, timed or per-key reveals, safe cleanup, and an optional Git commit guard. Authentication, permissions, requests, values, and files use the existing Convex data plane.

The plugin supports multiple Envpilot accounts, safe account switching, automatic cleanup of unchanged generated files, drift protection for files with local edits, capability-gated secret reveal, AuthKit browser sign-in and session refresh, and native IDE status and tool-window controls. It does not embed the web dashboard.

<!-- entry -->
---
title: Dynamic Routes Build Cleanly Again
version: v1.66.3
date: 2026-08-23
types: [fix]
---

Vercel Analytics read route parameters while Next.js prerendered every dynamic page. One shared component made project, organization, invitation, comparison and public-share routes each report the same build error.

Analytics now loads in the browser, where route parameters are available. The affected pages keep their partial prerendered shells and the production build completes without opting them out of instant navigation.

<!-- entry -->
---
title: CLI Sessions Stay Put Across Terminals
version: v1.22.3
date: 2026-08-22
types: [fix]
---

Envpilot access tokens expire after five minutes. A refresh started for one account could finish after another terminal changed the globally active account. The result was then saved to, or cleared from, whichever account happened to be active at that moment. That is how a command could report an expired session and leave `whoami` showing a different account.

Refreshes now stay bound to the account and token that started them. WorkOS retries caused by timeouts, rate limits or temporary service errors keep the session intact. A terminally rejected token expires only its own account, and the CLI never selects another identity for the running command. Concurrent terminals use WorkOS's replay-safe token rotation, then conditionally persist the result so an older response cannot overwrite newer credentials.

Unexpected CLI failures now include safe command, error-code and status tags in Sentry. Authentication mistakes stay out of error tracking, console breadcrumbs are dropped, and machine names, personal paths, arguments, tokens and secret values are never added as diagnostic tags.

<!-- entry -->
---
title: The Dashboard Stops Waiting For The Server
version: v1.66.0
date: 2026-08-19
types: [improvement]
---

Clicking a link in the dashboard used to do nothing for a moment. The sidebar, the breadcrumbs, the whole frame sat still while the server resolved your session, synced your account, and asked Convex three more questions. Only then did anything paint. Every one of the roughly thirty dashboard routes worked this way, because they all shared one layout that did all of it before rendering a single element.

Now the frame paints on the click, and the session arrives behind it.

### What Changed

The dashboard layout no longer waits for the session. It hands the lookup to the client as a promise and returns immediately, so the sidebar and chrome are part of the prerendered page rather than something the server assembles per request. Your account, organization and permissions stream in and fill it.

Routing was never the layout's job to protect — the proxy already turns signed-out visitors away before this code runs — so nothing about who can reach the dashboard has changed. The suspended-account and sign-in-failure screens now arrive with the session instead of in place of the page.

The public pages moved the same direction. Plan data on the landing and pricing pages, the rendered changelog, and both sitemaps are now built once instead of on every visit.

### Fewer Requests On The Way In

Links used to trigger one prefetch each. A projects grid with twenty cards meant twenty requests for what was, in the end, the same route. Next.js now fetches one reusable shell per route and shares it across every link that points there.

### Under The Hood

Upgraded to Next.js 16.3 with Cache Components and Partial Prefetching enabled across the web app, blog and docs. The dev server also uses substantially less memory, and repeat builds reuse a disk cache.
---
title: A Sandbox That Only Sandboxed What It Meant To
version: v1.22.2
date: 2026-08-19
types: [fix]
---

`envpilot run -- bun run dev` started the command, injected all 48 variables, and then watched the dev server die on `convex: command not found` and, once that was resolved, `convex dev exited with code 1`. The secrets were never the problem. The isolation around them was.

### The CLI Config Moved, Not Your Home Directory

Local builds run through a sandbox so a development CLI can never read or overwrite the production login. It did that by pointing `HOME` at a throwaway directory, because that is where the config library looks.

`HOME` is inherited by every child process. So the command `run` spawned inherited it too, and `convex dev` went looking for its own credentials in `~/.convex` inside a directory that had never held them. It exited 1. Anything else that keeps state in a home directory (git, ssh, tool caches) would have failed the same way, for the same reason, with an error naming a tool that was working perfectly.

The CLI now understands `ENVPILOT_CONFIG_DIR`, which moves only its own accounts and run cache. The sandbox sets that instead, so a child process keeps the real home and the production login stays just as unreachable. The variable is useful outside the sandbox too: CI can hold a separate login without touching `HOME` either.

### Project Names in the Project Picker

`envpilot init` and `envpilot switch` printed the stored icon identifier beside each project, so the list read `framework:t3 hello-2` and `folder hello5` and `globe hello`. It shows the name now. Where two projects in one organization share a name, and only slugs are unique, the slug is appended dimmed so the rows stay distinguishable.

<!-- entry -->
---
title: Importing a Real .env File
version: v1.65.1
date: 2026-08-19
types: [fix]
---

Importing a 48-variable `.env` failed from the 31st key onward and reported it as sixteen copies of a JSON blob with a stack trace attached. Three separate defects, all fixed.

### One Reservation Per Import, Not One Per Variable

The import path created variables one call at a time, and each call spent from a bucket holding thirty per minute. A file with more than thirty new keys therefore imported partially and failed loudly on the rest, which is exactly what the rate limit was never meant to do: throttle a single legitimate action.

Imports, `envpilot push` and project templates now reserve their whole budget once and write through a single transaction. An import either lands completely or not at all, so the project can no longer come up half-populated. The same batch path already existed for templates; the import and push paths simply were not using it.

The per-variable bucket has also been raised, since it now only ever sees someone adding variables by hand in the dashboard: 60 a minute, with a burst of 120.

### Errors People Can Read

A throttled write surfaced as `{"kind":"RateLimited","name":"variableCreate","retryAfter":396.0000000000207}` followed by a `node_modules` stack. Two reasons: the sanitizer only unwrapped string payloads, and its stack-stripping pattern did not match the `at async handler (...)` frames a Convex action produces.

Both are fixed, so that becomes one sentence with a retry time. Bulk paste also groups failures by cause instead of repeating the same message once per key, and no longer fires a toast per variable on top of its own summary. Sixteen identical lines collapse to one that names the cause and counts the keys.

### Project Picker Shows Project Names

`envpilot init` and `envpilot switch` rendered the stored icon identifier next to each project, so the list read `framework:t3 hello-2` and `folder hello5`. It now shows the name, with the slug appended only when two projects in the same organization share one.

<!-- entry -->
---
title: Clearing Out What No Longer Runs
version: v1.12.0
date: 2026-08-19
types: [improvement]
---

Four pieces of the platform were costing something and returning nothing. All of them are gone.

### Anomaly Detection Is Off the Tier Sheet

Behavioral anomaly detection was removed from the product in July 2026 — the engine, its tables, its crons and its admin console all went in one commit. What survived was two rows in the feature registry, `anomaly_detection` and `anomaly_detection_limit`, still rendering in Tiers & Limits as switches that gated code which no longer existed.

Dropping a key from the seed file stops it being re-created but never deletes the row already there. A new `purge-retired-features` migration does the deleting, for the registry entries and every per-tier override pointing at them. It reads a list, so retiring the next feature is one array entry rather than another migration.

### Sixteen Migrations Down to Six

The migrations page had accumulated four categories and sixteen entries, most of them one-shot drains that had already been run everywhere, seeds for tables the product no longer reads, and wipe buttons for data nothing seeds. Ten are gone.

What is left is one category, **Core**, holding the five seeds the platform actually needs plus the registry purge above. Three of those five run automatically on every deploy; the page now says which three, instead of naming two that never did.

The deleted seeds took 1,996 lines of dead seed data with them, and the roles page no longer offers to run a migration that does not exist.

### Web Traffic Dashboard Removed

The admin panel had a Web Traffic page that polled Umami's API for pageviews and visitor counts. Umami's API is no longer on a free plan, so every load of that page spent real money and real error budget to re-render a dashboard Umami already serves better on its own site.

The page, its Convex actions, and the `UMAMI_API_KEY` / `UMAMI_WEBSITE_ID` / `UMAMI_SHARE_URL` environment variables behind them are removed. Client-side pageview tracking is untouched — the data is still being collected, it is just read where it lives.

### The Changelog Table Is Gone From the Database

This page stopped reading from the database in v1.65.0, when entries moved into a markdown file in the repository. The `changelog` table stayed behind anyway, along with its queries, its scheduled-publish mutation and an admin CRUD module that no screen had linked to since the move.

The table is now out of the schema, and with it the publish path, the query module, and the entry in the admin data browser's table list. Production data was already cleared, so nothing is being dropped that anyone can still reach.

### Every Action Off the Node 20 Runtime

GitHub is retiring Node 20 for Actions. Thirteen pinned actions still declared it and were being force-run on Node 24, which is a warning today and a failure later. Each is now on a major that declares `node24`, verified against its published manifest rather than assumed.

The Node the project builds with has not changed: CI still installs Node 22 LTS. The runtime an action declares is the one GitHub executes that action's own JavaScript on, and there it offers only the deprecated Node 20 or Node 24.

<!-- entry -->
---
title: "Docker: Variables and Secret Files in Any Image"
version: v1.0.0
date: 2026-08-19
types: [feature]
---

Envpilot now ships a Docker image. Copy one binary into your Dockerfile and your project's variables and secret files are there, at build time and at runtime.

```dockerfile
FROM python:3.12-slim
COPY --from=ghcr.io/rafay99-epic/envpilot:1 /envpilot /usr/local/bin/envpilot
ENTRYPOINT ["envpilot", "exec", "--"]
CMD ["python", "app.py"]
```

### What Changed

- `ghcr.io/rafay99-epic/envpilot:1` is a single statically linked binary with no runtime and no libc of its own, so it works in `scratch`, distroless, `alpine` (musl), `python`, `golang` and `eclipse-temurin` alike. It is 5 MB
- Three commands: `pull` writes a dotenv file, `files` writes secret files at their recorded permissions, and `exec` injects variables into your process without anything touching a filesystem
- At build time the binary is mounted rather than copied, so neither it nor your values become a layer in the finished image
- The credential is read from a mounted secret through `ENVPILOT_TOKEN_FILE`, never from a command-line flag where `ps` and build logs would capture it
- `exec` forwards signals and exits with your process's exit code, so `docker stop`, restart policies and health checks behave exactly as they did before

### Worth Knowing

- A pull that cannot decrypt every variable aborts. A container that refuses to start is easier to diagnose than one running on half its configuration
- Variables are read once, at start. A rotated value reaches the container on its next restart
- Docker is its own surface with its own plan feature, not a mode of the REST API. Create a key with the **Docker** preset under Organization → Settings → API Keys; it needs the `variables` resource, plus `files` if you pull secret files
- Because it is independent, your plan can include container delivery without including the public API, and disabling one never disables the other
- Docker also gets its own rate-limit bucket, sized from the real workload: a container start costs at most two value-returning calls, and the burst covers 60 of them starting at once. A restarting fleet cannot spend your CI pipeline's budget, and a crash-looping container cannot throttle your deploys
- Your plan caps how many active Docker keys an organization may hold, with the same cap now applying to GitHub Action keys. Revoking a key frees its slot immediately, so rotating a credential works even at the limit

### How It Ships

The image releases the same way the GitHub Action does. Bumping `packages/docker-image/package.json` is the release, and the pipeline runs in order: a change to the package triggers the smoke job, which builds the binary and runs it inside `scratch`, `alpine`, `python`, `golang` and both distroless variants before anything is published. Only once that passes and Convex has deployed does the image push to GHCR, tagged with the exact version and the floating `:1`, and mirror its Dockerfile, README and LICENSE to the public repo. The GitHub release then reports both.

Nothing rebuilds when the package has not changed.

The fetcher is written in Go for one reason worth stating plainly: it has to run inside whatever base image you picked. A binary compiled from TypeScript links against a libc and dies with `exec: no such file or directory` in an image that does not ship the matching loader. Go with `CGO_ENABLED=0` has no loader dependency at all, which is what makes the `scratch` case above possible — and it is 5 MB rather than 95 MB.

Full documentation is at [docs.envpilot.dev/docker/overview](https://docs.envpilot.dev/docker/overview).

<!-- entry -->
---
title: A Faster, Static Changelog
version: v1.65.0
date: 2026-08-18
types: [improvement]
---

The changelog no longer reads from the database. It is one markdown file in the repository, rendered at build time through the same pipeline as the blog and the documentation.

### What Changed
- Entries live in `apps/web/content/CHANGELOG.md`, newest first. Adding a release is a commit, not a database write
- The page renders with the shared documentation components, so headings, lists, tables, links and code blocks look identical to a blog post or a docs page
- The page is fully static. It no longer regenerates on a timer, which was the single largest source of hosting cost on the marketing site
- The hourly job that published scheduled entries is gone. A release goes live when its entry merges

### Elsewhere
- The uptime pill in the footer has been removed. The blog and the docs were fetching it cross-origin on every page load
- Public marketing pages no longer run the authentication middleware. They never read a session, so it was work with no result
- The release manifest at `/api/version` is now served from the CDN. Update checks and the minimum-version block are unchanged

<!-- entry -->
---
title: Navigation, Dialogs and Notices
version: v1.64.0
date: 2026-08-18
types: [improvement]
---

A pass over the parts of the dashboard that had drifted away from the rest of it.

### Getting Around
- Every dashboard page now carries a breadcrumb trail with a back control. The arrow returns you to wherever you came from, and the trail moves up the tree, which matters when you arrived from search or the command palette
- Pages used to carry their own back arrow pointing at a fixed destination, which was the wrong one whenever you had not come from there

### Dialogs
- Opening a dialog dimmed the page but left the sidebar fully lit. It now covers the whole window
- Deleting a variable asks you to type its name, the same as deleting an organisation
- Confirmation dialogs are quieter, and severity is carried by the frame rather than a large filled button

### Notices
- Success and error messages are toasts. They used to be a full width banner that pushed the page down when it appeared and again when it left

### Version History
- Opens in a side drawer and starts on the comparison between the two most recent versions, rather than a list you had to switch modes to compare

### Creating A Project
- The template picker and the project form are full width, separated by a single rule instead of nested panels
- Templates read as a list of rows, with search and category filters to narrow them

<!-- entry -->
---
title: "Fixed: Template Variables Could Go Missing"
version: v1.64.0
date: 2026-08-18
types: [fix]
---

A project created from a template could come up with variables missing, with nothing on screen to say so. If you have created projects from templates in quick succession, it is worth checking them.

### What Happened
- Variable creation is rate limited to 30 a minute per organisation, which is a sensible limit and was working correctly
- The browser sent one request per variable and did not check whether each one succeeded, so once the limit was reached the refusals were discarded silently
- One template on its own stayed under the limit. Creating several projects within the same minute did not

### What It Looks Like Now
- The whole batch is counted against the limit once, before any work starts
- A refusal stops the create and tells you why, instead of a project quietly arriving short
- A batch that fails partway leaves no project behind and no stored secrets stranded

### Worth Checking
- Open any project you created from a template shortly after another one and compare its variable list against the template

<!-- entry -->
---
title: Creating a Project From a Template Is Now One Step
version: v1.64.0
date: 2026-08-18
types: [feature]
---

Picking a template used to send one request per variable from your browser, one after another, while you watched a spinner. A template with eight variables meant eight round trips before the page moved.

### What Changed
- Creating the project is a single call. You land on the project as soon as it exists, instead of waiting for every secret to be encrypted first
- Secrets are encrypted several at a time rather than one after another
- A status line along the bottom of the variables panel shows the count as it climbs, and disappears when the rows arrive

### All Or Nothing
- Every variable is written in one transaction. A template either lands complete or does not land at all, so you will never open a new project and find half of it there
- If a template names the same key twice for the same environment, it is refused before anything is written, and the message names the key
- The same key across different environments is still allowed, exactly as before

### Import And Export Too
- Both now encrypt and decrypt several values at a time instead of one after another, so large files finish noticeably sooner
- A key the platform cannot accept is skipped and counted rather than failing the whole file

<!-- entry -->
---
title: Environment Comparison Has Been Removed
version: v1.63.0
date: 2026-08-15
types: [breaking]
---

The Compare screen and the `envpilot diff` CLI command are gone. Variable history is untouched.

### What Was Removed
- The **Compare** button on the project header, and the environment diff screen behind it
- `envpilot diff <envA> <envB>` in the CLI, including its `--values` and `--json` output

### Why
- The dashboard comparison never read your values. It compared internal vault reference IDs, so two environments holding the identical secret were reported as "changed" whenever they were written separately
- A variable you lacked permission to read was drawn the same as a variable that did not exist
- Past 500 variables the comparison silently truncated, with nothing on screen to say so

### What Still Works
- **Variable history** is unchanged: every version, who changed it, and rollback
- The version comparison inside a variable's history panel is a separate feature and stays

<!-- entry -->
---
title: Creating an API Key Now Tells You What It Needs
version: v1.62.0
date: 2026-08-14
types: [improvement]
---

Creating an API key used to leave the Create button greyed out with no explanation when something was missing. The form now states its requirements up front and explains anything left undone.

### Start From What the Key Is For
- Choose a purpose — Agent / MCP, GitHub Action, REST read-only, or Custom — and the surface and resources are set to a combination that works
- Project and environment scope stay a deliberate choice, because no default is safe for every organisation
- Surfaces, resources, and expiry remain fully editable under Advanced

### Requirements Are Visible Before You Submit
- Required fields are marked, and expiry is labelled optional
- The key name shows its limit of 1 to 100 characters, with a live count
- Create is always clickable; pressing it with something missing lists exactly what is left, and highlights the field

### Rules That Used to Fail Only After Submitting
- A key cannot carry both documentation and secret files, and the form now says so before you try
- A GitHub Action key must be scoped to exactly one project and carry variables, optionally secret files
- Every rule shown here is the rule the server enforces, so the form and the backend can no longer disagree

### A Calmer MCP Section
- The list of MCP tools a key unlocks is summarised in one line and expands on demand instead of filling the panel

<!-- entry -->
---
title: Account, Organization, and Project Settings Now Work the Same Way
version: v1.61.0
date: 2026-08-14
types: [improvement]
---

The three settings screens were built at different times and had drifted apart. They now share one layout, one set of controls, and one set of rules.

### One Layout Instead of Three
- Sections are separated by a rule and a heading rather than stacked cards inside cards
- Only the things you can actually interact with — inputs, buttons, toggles, colour swatches — are outlined
- Every settings screen reads the same on a phone, and long tab rows scroll instead of wrapping

### Nothing Is Lost by Accident
- A single save bar appears once a screen has unsaved changes, and saves the whole tab at once
- Leaving a tab or closing the browser with unsaved edits now asks first
- Discarding restores exactly what was loaded

### Easier to Find and Link
- Every settings tab has its own address, including project settings, so a tab can be linked and reopened
- Settings destinations are searchable from the command palette across all three scopes
- Organisation tabs that need the owner role are shown with the reason instead of quietly disappearing

### Consistent Colours and Clearer Danger Zones
- Project colours and variable tag colours now come from one shared palette that is legible on the dark theme
- A colour saved before this change is preserved and stays selected, so no existing choice is overwritten
- Destructive actions list their consequences and require the exact name before they can run

### Fixes
- The large "ENVPILOT" wordmark in the site footer is visible again
- "Back to project" links, the documentation title editor, and the selected project icon are no longer invisible against the dark background

<!-- entry -->
---
title: Project Deletion Now Finishes the Whole Job
version: v1.59.4
date: 2026-08-13
types: [fix]
---

Deleting a project now hides access immediately and queues a durable, permanent cleanup of the data and external secrets owned by that project.

### A Clearer Delete Flow
- Only the organization owner can delete a project
- The confirmation panel lists what will be removed and requires the exact project name
- The destructive action stays disabled until the name matches, then shows a disabled loading state while deletion is secured
- Deleted and inaccessible project URLs show a clean "Project not found" state instead of rendering stale settings or crashing

### Complete Project Cleanup
- Environment variables, version history, permissions, shared accounts, secret files, requests, secret shares, documentation, favorites, member assignments, and access records are removed
- Vault objects and stored file blobs are deleted before their database rows, preventing unreachable external data
- Project scopes are removed from API keys, webhooks, and invitations; credentials or destinations with no remaining scope are revoked or disabled
- The project settings row is removed only after every cleanup stage completes; security audit history remains available

### Designed for Large Projects and Predictable Convex Cost
- External deletions run in batches of 8 and database cleanup in batches of 64
- A lease and watchdog recover interrupted work, while failed provider calls retry with bounded exponential backoff
- Project reads exclude the project as soon as deletion starts, so users lose access immediately without forcing the entire cascade into one expensive request

<!-- entry -->
---
title: "Faster, Real-Time Project and Organization Workflows"
version: v1.59.2
date: 2026-08-13
types: [improvement]
---

Project, organization, member, and tag workflows now use authenticated Convex queries and mutations directly instead of bouncing routine dashboard work through an extra Next.js API layer.

### What You Will Notice
- Project and organization updates arrive through the same real-time connection that powers the rest of the dashboard
- Creating, editing, moving, and managing access no longer waits on an unnecessary server round trip
- Errors are presented consistently instead of changing shape between API routes and Convex functions

### Safer Authorization
- Convex derives the acting user from the signed-in identity instead of trusting user ids sent by the browser
- Organization and project membership checks live beside the data operation they protect
- Current-user organization queries only return organizations where that user has an active membership

### Bounded Cleanup
- Tag deletion now removes variable and project references through scheduled, paginated batches instead of one unbounded transaction
- Large legacy organizations receive an explicit overflow state while cleanup continues, avoiding an expensive full-table read
- The work is split into small resumable units to keep Convex execution and database costs predictable

<!-- entry -->
---
title: One Design System Across Every Surface
version: v1.59.0
date: 2026-08-13
types: [improvement]
---

The dashboard now wears the same design language as the redesigned landing page, and every colour in the product comes from one file instead of being spelled out in each component.

### The Dashboard Matches the Marketing Site
- Panels carry the landing page's chrome — a mono title bar, a fine ring, and a soft top highlight — instead of the old macOS-style window dots
- The sidebar sits on its own darker surface, so navigation reads as chrome rather than as more page
- Page titles follow one pattern everywhere: the four competing heading styles the dashboard had grown are gone
- Widget toolbars are no longer copy-pasted per widget, so the "View all" rows behave identically wherever they appear

### Colours Live in One Place
- Every surface, line, text tone and status colour is a named token — change the token and the dashboard, admin panel, blog and docs all follow
- Roughly 7,100 hard-coded colour classes across the web app, admin panel, blog, docs and the shared component library were migrated onto those tokens
- The stock colour palette has been removed from the build entirely, so a hard-coded colour is no longer something the platform can accidentally ship
- Charts, form controls, scrollbars and focus rings draw from the same tokens as everything else, rather than from their own private values

### Fixes Along the Way
- Dashboard body text was falling back to Arial instead of the intended Geist typeface wherever a component did not set a font itself
- Several confirm and primary buttons were rendering dark text on a dark fill, leaving their labels effectively invisible
- Light-mode styles left over from before the platform went dark-only have been removed; they never painted, but they made every component harder to read

<!-- entry -->
---
title: Owners Hold Every Capability, By Construction
version: v1.57.1
date: 2026-08-09
types: [fix]
---

A round of fixes to the role system and to how documentation page limits are counted.

### Owners Can No Longer Fall Behind Their Own Organization
- The owner's capability set is now derived from the capability catalog rather than listed by hand, so a capability shipped in a new release reaches the owner automatically
- Owner capabilities resolve from code, not from the stored role row — an organization created before a capability existed no longer has to wait for a re-seed to use it
- Both the permission checks and the admin role matrix read the same resolved set, so what the matrix shows is what the platform enforces

### Documentation Deletion Follows Publication
- You can always revise your own page and trash your own draft
- Once a page is published it belongs to the team, so deleting it requires the delete capability no matter who wrote it — an author can no longer unilaterally remove a page their teammates already rely on

### Page Limits Cost Nothing on Unlimited Plans
- Page counts are now evaluated lazily, so an organization with unlimited pages never runs the count behind a limit that can never apply
- Counting stops at the cap instead of reading one project past it, and reports the exact number at the ceiling

### Free-Tier Availability Actually Reaches Existing Organizations
- Tier defaults only ever get inserted, never overwritten, so the move of documentation onto the free plan would not have reached organizations created earlier
- A scoped migration now applies the three documentation values to existing plans, leaving every other tier setting untouched

<!-- entry -->
---
title: Documentation on the Free Plan, and Roles That Govern It
version: v1.57.0
date: 2026-08-09
types: [improvement]
---

Documentation is how a project explains itself, and locking it behind Pro made the free plan worse at the one thing it exists to show. Project Documentation is now on every plan, bounded by page count rather than by a gate — and it answers to the same role system as everything else in the platform.

### Available on Every Plan
- Free organizations get **10 pages per project** and **25 pages across the organization**; Pro is unlimited
- Only active pages count — moving a page to the trash frees its slot immediately, and restoring one re-checks both caps
- The dashboard hides **New Page** and explains which cap is full before you write a page it would refuse to save
- Creation over MCP is bounded by the same numbers, so an agent cannot route around a limit the dashboard enforces

### Roles Now Govern Documentation
- Four new capabilities — draft a page, edit anyone's page, publish, and delete anyone's page — replace the blanket write access every member previously held
- Publishing is its own capability: Editors and above hold it, Developers can draft but never publish, and Viewers hold none of the four
- You can always revise your own page and trash your own draft; once a page is published, deleting it needs the delete capability no matter who wrote it
- Buttons you cannot use no longer appear, and the trash lists only pages you can actually restore
- Owners now hold every capability by construction, so a capability shipped after an organization was created can no longer leave its owner locked out

<!-- entry -->
---
title: "Project Documentation: Agents Draft, You Publish"
version: v1.56.0
date: 2026-08-09
types: [feature]
---

Handing a finished feature to the person who has to integrate it usually means opening a throwaway agent session, pasting PR links, and asking it to reconstruct documentation from diffs — archaeology, under deadline, by a session with no context. Project Documentation makes the pages a by-product of the work instead: your coding agent writes them as it builds, you review them against the plan you wrote, and publishing is the act that makes them real.

### Agents Draft, Humans Publish
- A coding agent proposes pages over MCP with `envpilot_create_doc`; every one lands as a **draft**
- Drafts are invisible to your team and returned by no MCP read at all — nothing an agent wrote reaches another agent until a person publishes it
- You review against the plan the work came from, which catches implementation drift as well as prose errors
- Editing a published page returns it to draft, so changed text gets a second look before readers see it

### A Real Writing Surface
- Write, Split and Read modes, with the preview scrolling to the block your caret is in rather than guessing by ratio
- Double-click any block in Split to jump the caret to that spot in the markdown
- List continuation, Tab indent, a formatting toolbar over the native undo stack, and a heading outline you can navigate
- Pages group into modules, so an e-commerce project can keep wallet, warehouse and rider endpoints apart

### Search That Finds What a Page Says
- Full-text search across titles **and** page bodies, backed by Convex search indexes
- Drafts are filtered inside the index, so an unreviewed page can never surface in a teammate's search
- The same search is available to agents through `envpilot_search_docs` and `envpilot_get_doc`

### Documentation Never Carries Secrets
- Every write is scanned: credential shapes are rejected outright, and assignment-shaped lines are flagged for review
- Pages may name a variable such as `API_BASE_URL`, never its value — readers resolve values through their own access
- An API key cannot hold both the `docs` and `files` scopes, so documentation and decrypted key material never share one credential
- Text that instructs an agent to call a tool is refused, and every publish, edit and deletion is audit-logged

### Deleting and Restoring
- Deleted pages go to the project trash with the same 7-day window as variables, accounts and files
- Restoring always returns a page to draft — content that has not been reviewed since deletion does not go straight back to readers

Available on Pro.

<!-- entry -->
---
title: "Secret Files: Keystores, SSH Keys and Certificates"
version: v1.55.0
date: 2026-08-03
types: [feature]
---

Envpilot solved half the secret problem. `DATABASE_URL` was covered; `upload.jks`, `id_ed25519`, `google-services.json` and `AuthKey.p8` were not — so they lived in Slack DMs, 1Password notes, and one teammate's laptop. Secret Files makes them first-class: uploaded from the dashboard, encrypted, and written to their exact path by the CLI and the VS Code extension.

The goal, in one line: `git clone && envpilot pull` should produce a repository that builds — not one that builds after you ask someone for the keystore.

### Encrypted in Two Places, Readable From Neither
- Each file is sealed with its own AES-256-GCM key; the ciphertext goes to file storage and the key goes to the vault, so neither store alone can reveal anything
- A fresh key and nonce are generated on every write, so the classic GCM reuse failure is unreachable rather than merely guarded against
- Tampered or truncated content fails loudly instead of producing a half-written signing key

### A Path and a Mode, Not Just Bytes
- Every file carries the destination path and POSIX mode it should land at, so nobody has to remember that a keystore belongs in `android/app/`
- The same path may exist in several environments as long as they do not overlap — a development and a production `google-services.json` coexist, and each environment pulls the right one
- Files are written atomically at `0600` or `0400`, and their paths are added to `.gitignore` before the file exists

### In the CLI
- `envpilot files list | status | pull | add | get | rm`, plus `--files` on `envpilot pull`
- `status` compares a local copy against the server by checksum — no decryption, no download, no audit entry
- `pull` refuses to overwrite a local file that differs from the server unless you pass `--force`, and repairs permissions that have been loosened since the last pull

### In VS Code
- Files materialise alongside `.env` on every sync, and carry the same protections: clipboard guard, unauthorized-edit reversion, and removal when a project is unlinked
- Contents are masked in the editor by format — JSON, YAML, TOML and PEM keep their keys, comments and structure readable while every value is hidden
- Revealing values is role-based: an organization owner or team lead can unmask for 30 seconds, and a role without the permission never sees the option

### Access and Limits
- Per-file read and write grants, mirroring shared accounts, with every upload, download, grant and revocation recorded in the audit log
- Deleted files go to the trash with the same retention window as variables and accounts, and can be restored
- Available on the free plan up to three files, unlimited on Pro

<!-- entry -->
---
title: "VS Code Extension: Copy Works Everywhere Again"
version: v1.16.1
date: 2026-08-02
types: [fix]
---

The clipboard guard was supposed to stop secrets being copied out of managed `.env` files. Instead it disabled copy and cut in **every** file — TypeScript, C#, project files, anything — in every window, whether or not a project was linked. This release fixes that.

### What Was Wrong
- The guard replaced VS Code's built-in copy, cut, and copy-with-syntax-highlighting commands globally the moment the extension started
- Unprotected files were meant to be handed back to the editor's own copy command, but that hand-off ran asynchronously outside the editor's clipboard gesture and failed silently — so `Cmd+C` did nothing at all
- Setting `envpilot.clipboardGuard.scope` to `off` did not help, because the replacement command was still installed; disabling the whole extension was the only workaround

### What Changed
- The guard no longer registers, overrides, or shadows VS Code's built-in clipboard commands under any circumstance — outside a protected `.env` file the extension is not in the copy path at all
- Interception is now a `when`-clause keybinding tied to a context key that tracks the active editor, so it exists only while a protected file is focused
- If that context key is ever stale, the handler fails open and re-runs the real copy or cut instead of swallowing the keystroke — a broken clipboard is no longer a possible outcome
- Cursor and other VS Code forks are fixed too; the previous design left copy dead on those after the first `.env` file was opened

### Known Limitation
Right-click → Copy and the Edit menu inside a protected `.env` file are not intercepted. Covering them requires overriding built-in commands, which is exactly what caused this bug. The clipboard guard is a safeguard against accidental exposure, not a security boundary — `.env` files remain readable by any other tool on the machine, and real enforcement lives in role-based access control, the commit guard, and the audit log.

<!-- entry -->
---
title: "Slack & Discord Notifications with Project-Level Routing"
version: v1.54.0
date: 2026-08-02
types: [feature]
---

Envpilot can now send organization activity to the Slack and Discord channels where each team already works—without ever placing secret values in a message.

### Connect a Channel
- Connect Slack or Discord through a one-click OAuth flow and choose the destination channel during authorization
- Connect the same provider more than once when different teams or projects need separate destinations
- Manual webhook setup remains available as an advanced fallback

### Route Only What Matters
- Send activity from every project or select the exact projects assigned to a destination
- Choose event groups independently: variable changes, access requests, member activity, and security events
- Pause or resume a destination, send a test notification, update its routing, or remove it from one management view

### Secret-Safe by Design
- Notifications contain useful context such as project, environment, variable name, actor, and outcome—but never the secret value
- Provider webhook URLs are encrypted in the vault instead of being stored in plaintext
- Delivery is queued, rate-limited, retried safely, and automatically disabled after repeated permanent failures

### Production Polish
- The Integrations tab disappears completely when the feature gate is disabled and respects plan availability when enabled
- Slack and Discord use their real product marks, with clear loading, empty, success, and error states throughout setup
- Existing Pro subscribers are returned to billing with a friendly "already on Pro" notice instead of a raw checkout error
- The landing page now showcases Slack, Discord, GitHub Actions, MCP, the read-only REST API, and the engineering blog as connected Envpilot workflows

<!-- entry -->
---
title: API Key Creation Now Explains What MCP Needs
version: v1.53.0
date: 2026-07-20
types: [improvement]
---

A fresh API key could pass every form check and still fail on its first MCP call — the default scopes didn't include the `projects` resource that every MCP session starts with. The create-key form now makes MCP requirements impossible to miss.

### Create-Key Form
- Selecting the MCP server surface shows a live checklist mapping each resource to the MCP tools it unlocks (`projects` → `envpilot_list_projects`/`envpilot_search`, `variables` → variable reads, `accounts` → shared accounts, `requests` → variable requests)
- A warning appears when the `projects` resource is deselected — assistants open every session by listing projects, so a key without it fails immediately
- New keys default to `variables + projects` so the out-of-the-box key works with MCP clients

### Rotating a Key
- The one-time key reveal now includes guidance for swapping a new key into an existing MCP client setup — including the `claude mcp remove` step Claude Code requires before re-adding a server
- The MCP docs gained a [Rotating or updating a key](https://docs.envpilot.dev/mcp-server) section covering Claude Code, Codex, Claude Desktop, and Cursor

### Docs
- Both MCP tool tables now show the API-key resource each tool requires, and a required-scopes callout sits next to the setup instructions

<!-- entry -->
---
title: Public API and MCP Errors Say What Actually Went Wrong
version: v1.53.0
date: 2026-07-20
types: [fix]
---

In production, every denied REST or MCP request answered with an opaque error — an invalid key, a missing scope, and a rate limit all looked identical. Fixed across the whole machine-credential surface.

### What Changed
- MCP tool calls now return the real reason: `Invalid or revoked API key`, `That resource is not in this API key's scope`, `This API key is not enabled for this surface`, rate limits with a retry delay — instead of a generic `Server Error`
- REST API denials return their proper status codes again: 401 for a bad key, 403 for scope/surface/plan denials, 404 for out-of-scope projects, 429 with `Retry-After` for rate limits — previously all of these surfaced as 500
- The GitHub Action's secret pulls get the same treatment — a denied pull now fails with an actionable message instead of a generic server error

### Why It Was Invisible
The bug only existed in production, where the platform redacts internal error details; development builds always showed the real message. A new [Troubleshooting section](https://docs.envpilot.dev/mcp-server) in the MCP docs lists every error string and its fix.

<!-- entry -->
---
title: Manage Variables and Approve Requests Without Leaving the Terminal
version: v1.19.0
date: 2026-07-20
types: [feature]
---

The CLI grew the commands a terminal-first workflow was missing — no more bouncing to the dashboard for everyday changes.

### Single-Secret Edits, the Safe Way
- `envpilot secrets set` — a guided two-step flow: the key is validated first, then the value is typed into a MASKED prompt, so secrets never land in your shell history or on screen (`KEY=VALUE` inline still works for CI)
- Role-aware: if your role can't write directly, the same flow files a variable request for review instead of rejecting you
- `envpilot secrets rm KEY` moves a single secret to trash (recoverable from the dashboard)
- Named `secrets` to match what your fingers already know from other tools; `var` works as an alias
- Plan limits and permissions are enforced server-side and reported in plain language

### Review Requests in the Terminal
- `envpilot requests approve|reject|cancel <id>` — close the request-approval loop without opening the web app
- Approving a machine (valueless) request prompts for the secret MASKED and encrypts it server-side; `--value` exists for CI
- The request list now shows an ID column to act on

### Compare Environments
- `envpilot diff staging production` shows which keys differ between two environments; add `--values` to compare values too

### Scripting
- `--json` output on `requests` and `diff` for piping into other tools

<!-- entry -->
---
title: envpilot run Picks Up Variable Changes Instantly
version: v1.19.0
date: 2026-07-20
types: [fix]
---

`envpilot run` used to cache decrypted secrets for an hour and make no server contact within that window — so a variable you changed in the dashboard could stay invisible to `run` for up to an hour.

### What Changed
- Every run now does one cheap freshness check (metadata only, no secret decryption) and re-decrypts only when a variable actually changed — dashboard edits show up on the very next run
- run now tells you when accessible variables live only in another environment: "Injected 8 of 12 — 4 not in development: FOO, BAR" instead of silently dropping them
- The `-e` flag is validated against development / staging / production
- Decryption failures and role-scope restrictions are surfaced on every run, including cache-served ones

### Compatibility
- Pass `--cache-ttl <seconds>` to restore the old skip-the-check behavior for a fixed window
- Offline fallback is unchanged — a cached run still works without network, and says so

<!-- entry -->
---
title: Project Metadata Reads Now Enforce Membership
version: v1.52.1
date: 2026-07-19
types: [security]
---

The remaining project read paths now enforce the same visibility rule as the project list.

### What Changed
- Fetching a project by id and listing an organization's projects both require an authenticated caller with an active membership in that organization
- Members without the assignment bypass only see projects they are assigned to — matching what the dashboard already shows
- Web API routes resolve projects as the signed-in caller instead of a server-side service identity

### Who Is Affected
- Owners and admins: nothing changes
- Unassigned members: project-scoped API endpoints now answer "not found", consistent with the dashboard
- CLI, VS Code extension, public API, MCP, and the GitHub Action: unaffected — machine flows keep their own authorization pipeline

<!-- entry -->
---
title: Project Lookup Hardening
version: v1.52.0
date: 2026-07-19
types: [security]
---

A defense-in-depth pass on how projects are looked up and how server logs treat credentials.

### Membership-Gated Project Lookup
- The by-slug project lookup now requires an authenticated caller with an active organization membership; members without the assignment bypass must be assigned to the project
- Machine surfaces (public API, MCP, GitHub Action) are unaffected — they authorize through their own API-key pipeline as before

### Log Hygiene
- Invitation emails and tokens no longer appear in server logs; invitation tokens are logged as a short non-reusable prefix, only for correlation

<!-- entry -->
---
title: Faster Dashboard Navigation on Next.js 16.2
version: v1.52.0
date: 2026-07-19
types: [improvement]
---

Moving around the dashboard is noticeably lighter — repeat navigations are instant and route bundles got smaller.

### Snappier Navigation
- Visited dashboard pages are now kept warm for three minutes instead of thirty seconds — switching between projects, variables, and team no longer re-runs the server layout on every hop
- The Trash and Shared pages resolve their project directly instead of waiting on the full project list first
- The Variables and Requests tables animate with plain CSS — a whole animation library dropped out of both routes

### Platform Upgrade
- All three apps now run **Next.js 16.2** — 25-60% faster server rendering plus smarter layout deduplication and prefetching on navigation, for free

### Polish
- Tailored loading skeletons for the data-heavy dashboard pages, shaped like the content they precede
- Dedicated error screens for project, organization, and invitation pages that distinguish "not found" from a transient failure
- The blog and docs finally have styled 404 pages — a broken link lands in the site shell with a way back, not a bare browser error
- Blog and docs pages build faster: every article and doc is parsed exactly once per build, and `llms-full.txt` now includes the full source of every architecture diagram

<!-- entry -->
---
title: AI Agents Can Now Request Variables — Humans Approve
version: v1.51.0
date: 2026-07-18
types: [feature]
---

An AI agent working through the MCP server can now ask for an environment variable it needs — and a human decides.

### Agent Requests, Human Approves
- Keys with the new opt-in **requests** resource can file a variable request over MCP, with a required justification explaining why
- Requests land in the same reviewer queue as developer requests, marked with an unmissable **automated** badge and the key's name
- The approver types the secret value at approval — agents never propose or see values they aren't scoped to read
- Machine credentials still never write secrets: a request is an ask, not a write

### Built-In Abuse Protection
- Strict per-key rate limit on filing (a few per hour), a cap on open pending requests, and a cooldown after a rejection that tells the agent why
- Requests from revoked or expired keys can't be approved, and stale machine requests auto-cancel after 30 days

### Public Rate Limits & Architecture Docs
- New docs pages: **Architecture** (the five surfaces and the trust model, with diagrams) and **Rate limits** (every machine-surface bucket, published — build against them instead of discovering them)

### Per-Key Activity
- The API Keys list now shows each key's recent pulls, denials, and requests filed

### Under the Hood
- The legacy CI/CD service-token system is fully retired — every machine credential is an API key now

<!-- entry -->
---
title: "One Token Model: A Single API Key for Every Machine Surface"
version: v1.50.0
date: 2026-07-18
types: [feature]
---

Every machine credential — REST API, MCP server, and the GitHub Action — is now one kind of API key, minted from one place.

### Surfaces on Every Key
- New keys declare exactly where they may be used: **REST API**, **MCP server**, and/or **GitHub Action**
- A leaked key is now useless outside the surfaces it was minted for; existing keys keep working everywhere they did before
- The key list shows each key's surfaces at a glance

### GitHub Action Keys, Locked Down
- An Action credential is an API key with the GitHub Action surface — locked to exactly **one project** and the **variables** resource, the only shape CI pulls need
- The wizard steers you into that shape automatically; the backend enforces it independently

### One Place to Mint
- The project-settings CI/CD Tokens tab no longer creates tokens — it lists legacy ones for revocation and points to **Organization Settings → API Keys**
- Existing CI tokens keep working unchanged: same `envpk_` secret, same endpoint, nothing to rotate

<!-- entry -->
---
title: "VS Code: Clipboard Lockdown, Value Cloaking & Secret IntelliSense"
version: v1.49.1
date: 2026-07-18
types: [feature]
---

The VS Code extension (v1.16.0) gets its biggest security and productivity update yet: secrets are now locked down inside the editor, masked on screen, and available as IntelliSense — without ever showing a value.

### Clipboard Lockdown
- Copy and cut are now **blocked in every Envpilot-synced .env file, for all roles** — no more accidental secrets on the clipboard
- Covers the hidden paths too: context-menu copy and "Copy With Syntax Highlighting", with protection that survives window reloads, file renames, symlinks, and case changes
- Fully configurable: `envpilot.clipboardGuard.scope` — every managed file (default), read-only roles only, or off

### Value Cloaking
- Secret values render as masked bullets in synced .env files — safe for screen shares and pair programming
- "Reveal values" shows them for 30 seconds, then re-masks automatically

### Secret IntelliSense
- Your project's variable names now autocomplete inside `process.env.`, `os.environ`, `ENV[`, `getenv(...)` and more — 13 languages supported
- Hover any env reference to see its project and environments with a **masked** value; revealing requires an explicit click and the right role
- Names only, served from the local cache — values are never rendered into the editor

### Reliability Round
- Remote variable changes no longer flash a false "You cannot edit it directly" warning for read-only teammates
- Changes made while your window was idle are picked up on focus — no more silently stale .env files
- Multi-root workspaces restore every linked folder on startup, env file writes are atomic, and account switching takes effect on the live connection immediately
- Expired sessions self-heal with an automatic refresh-and-retry instead of a sign-in prompt
- Dashboard panel fixes: the per-directory Remove button works and the sync indicator no longer sticks

<!-- entry -->
---
title: Older CLI and Extension Versions Now Require an Update
version: v1.49.0
date: 2026-07-18
types: [improvement]
---

The platform now requires CLI **1.18.0+** and VS Code extension **1.15.0+** — the first versions built for the new role system.

### Why
- Older builds talked to server endpoints that predate the new role system; keeping both paths alive forever would slow every future release
- Affected versions now show a clear update prompt instead of failing with confusing errors

### What to do
- CLI: `npm install -g @envpilot/cli@latest` (or `brew upgrade envpilot`)
- VS Code extension: update from your editor's extension panel

Nothing else changes — projects, variables, and roles are untouched.

<!-- entry -->
---
title: "A New Role System: Roles Managed from the Platform"
version: v1.48.0
date: 2026-07-18
types: [feature]
---

Roles are now managed from the platform itself — no more fixed role list baked into the apps.

### Roles, Managed from the Platform
- Roles live in a registry on the platform, so what each role can do is defined in one place and applied everywhere
- Two new roles are available out of the box: **Editor** (writes variables without managing the team) and **Viewer** (read-only access)

### Capability-Based Permissions Everywhere
- Permissions are now capability-based across the web app, CLI, and VS Code extension — every surface asks "what can this role do" instead of hardcoding role names
- The CLI and extension understand any role, including ones added in the future: file protection, variable requests, and command gating all follow the role's actual capabilities

### No Action Needed
- Existing users and their roles carry over exactly as they are — Owner, Project Manager, Team Lead, and Developer behave the same as before
- Older CLI and extension versions keep working unchanged

<!-- entry -->
---
title: "VS Code Unsync-on-Close: Secrets Never Outlive Your Editor"
version: v1.46.0
date: 2026-07-17
types: [feature]
---

**Heads up — behavior change.** After updating the VS Code extension (v1.14.0), synced .env files are now removed when VS Code closes, and restored automatically on your next sync. This is ON by default for every project.

### Unsync on Close
- Closing VS Code deletes the .env files the extension synced — secrets no longer linger on disk after your session ends
- **Hand-edited files are never deleted**: a file is only removed if its content still exactly matches what Envpilot last wrote
- Crashes are covered too: if VS Code is force-quit, the cleanup runs on the next launch
- A one-time notice in the editor explains the change when it first takes effect

### Per-Project & Per-Member Control (Pro)
- Project Settings → General gets a new **VS Code Sync** section: toggle unsync-on-close per project
- Pin individual members On / Off / Inherit — an override always beats the project default
- Free tier stays locked to the secure default (unsync ON); customization is a Pro feature
- Every toggle change and every cleanup is recorded in the audit log

### Restricted Mode Support
- The extension now runs in VS Code Restricted Mode with limited powers: it never writes secrets into an untrusted workspace, but cleanup still runs
- Trusting the workspace starts sync instantly — no reload needed

### Reliability Fixes
- Restored several extension backend paths that had silently broken project linking and real-time sync for published extension builds — link, unlink, and live revocation sync work again on all versions

<!-- entry -->
---
title: Envpilot Is Officially Launched — Plus a Proper Welcome
version: v1.40.0
date: 2026-07-12
types: [improvement]
---

Envpilot is out of early access and officially launched — and new users now get a proper hello.

### Welcome Email
- Every new signup receives a personalized welcome email introducing the platform
- Greets you by name, sent exactly once when your account is first created
- A failed email can never interfere with your signup

<!-- entry -->
---
title: Better Billing Management
version: v1.39.0
date: 2026-07-11
types: [improvement]
---

Now that real payments flow, managing your subscription got a polish pass.

### Invoices & Billing History
- New **Manage billing** link on the usage page plan strip takes you straight to the Billing tab
- From there, open Polar's hosted customer portal for invoices, receipts, and payment methods
- Settings tabs are now deep-linkable — share a URL that opens directly on Billing

### Cancellation Feedback
- Cancelling now asks why (required) — your feedback goes straight to us and shapes what we build next
- The flow is otherwise unchanged: Pro access continues until the end of your billing period, followed by a 7-day grace period

### Free Forever
- The "Alpha · Free during early access" badge is retired — the free tier is now simply **Free forever**
- FAQ, Terms, and Privacy updated to reflect the live billing flow and where to find your invoices

<!-- entry -->
---
title: Usage Page Revamp
version: v1.38.0
date: 2026-07-11
types: [improvement]
---

The organization usage page has been rebuilt around clarity — see your plan, your limits, and what needs attention at a glance.

### New Layout
- **Plan strip** up top: your tier, price, an Upgrade CTA, and a "Compare plans" link
- **Alert zone**: a red/amber banner calls out any resource at or above 80% of its limit — no more surprises
- **Every quota meter is always visible**, grouped by Resources, Variables & secrets, Sharing & collaboration, and Data retention — nothing hidden behind collapsibles
- **Plan features grid** shows what your current plan includes; locked features carry a Pro chip with an Unlock CTA
- Per-project variable breakdown lives under a compact "By project" toggle

### Polish
- Creating a variable with a key that already exists now shows a friendly, actionable message in the drawer instead of a raw backend error — and the drawer stays open so you can correct it
- Bulk paste now reports exactly what happened: how many were created, which keys were skipped as duplicates, and any other failures — nothing is silently swallowed

<!-- entry -->
---
title: Dedicated Project Trash Page with Empty Trash
version: v1.37.0
date: 2026-07-11
types: [feature]
---

Trash gets a real home — a dedicated page per project, with the power to purge early.

### The Trash Page
- New **Trash** link in the project header, next to Compare and Members
- Deleted variables and shared accounts in separate sections, rendered dimmed and struck-through — they are genuinely disabled while trashed
- Per-item Restore and a days-left countdown that turns red on the last day

### Empty Trash
- Permanently destroy everything in the project's trash right now, skipping the remaining retention days — with a confirmation dialog
- Vault objects are destroyed first, records only after every secret is confirmed gone; anything that can't be purged safely stays in trash and is retried automatically
- The action is audit-logged with purge counts

<!-- entry -->
---
title: "Security Hold: Freeze a Member's Access Instantly"
version: v1.36.0
date: 2026-07-11
types: [security]
---

For "their laptop just leaked" moments — suspend a member's access org-wide without removing them, and reinstate them exactly as they were.

### Security Hold (Pro)
- Suspend any member from the members page: every access path is denied immediately — web, CLI, extension, API, and MCP
- All of their sessions are killed, and their extension deletes synced `.env` files from the compromised machine
- Membership, role, project assignments, and per-variable grants stay intact — reinstating restores the exact prior state with nothing to rebuild
- Every suspend and reinstate is audit-logged

### Better Removal Experience
- Removed members now see a clear "your access to this organization has been revoked" screen instead of the org silently vanishing
- Users with no organizations left get a path to create their own workspace

### Extension Cleans Up After Itself
- Uninstalling the VS Code extension now deletes the `.env` files it synced — plaintext secrets no longer linger on offboarded machines
- Files you hand-edited since the last sync are always spared, and updates/reloads never trigger a purge

<!-- entry -->
---
title: "Envpilot Becomes a Platform: Public REST API & MCP Server"
version: v1.35.0
date: 2026-07-11
types: [feature]
---

A public REST API, a remote MCP server for AI assistants, and a unified API-key system to power them both — Envpilot is now a platform you can build on. Both surfaces are Pro features.

### API Keys
- Create org-scoped API keys in Organization → Settings → API Keys
- Fine-grained scopes: all projects or a specific list, chosen environments, chosen resources (variables, accounts, projects), optional expiry with countdown badges
- One-time reveal at creation, instant revocation, every denial audited
- Existing CI/CD service tokens keep working unchanged

### REST API v1
- `/api/v1/organization`, `/api/v1/projects`, `/api/v1/projects/{slug}/variables`, `/api/v1/projects/{slug}/accounts`
- Filter by environment, key list, or prefix; fetch metadata-only or ready-to-use `format=env` output
- Fail-loud by design: you get complete, correct data or a clear error — never partial results or placeholder values
- Per-key rate limits, uniform errors that never leak whether a resource exists outside your scope

### MCP Server for AI Assistants
- Point Claude Code, Claude Desktop, or Cursor at `/api/mcp` with an Envpilot API key
- Five read-only tools let your AI list projects, read variables, and search your scoped configuration
- Every tool call passes through the exact same authorization core as the REST API

### Documentation
- Five new docs pages: API quickstart, full API reference, MCP server setup, GitHub Action guide, and API security model

<!-- entry -->
---
title: "GitHub Action & CI/CD Service Tokens"
version: v1.34.0
date: 2026-07-11
types: [feature]
---

Pull your environment variables straight into CI — one revocable Envpilot token in GitHub instead of dozens of copy-pasted secrets.

### The Official GitHub Action
```yaml
- uses: rafay99-epic/envpilot-action@v1
  with:
    token: ${{ secrets.ENVPILOT_TOKEN }}
    environment: production
```
- Exports your variables to the workflow environment or a dotenv file
- Every value is masked in workflow logs before it is ever exported — keys and values are never printed

### Service Tokens (Pro)
- Read-only machine tokens scoped to one project and explicit environments — created in Project → Settings → CI/CD Tokens
- The token is shown exactly once at creation; only a hash is ever stored
- Revocation is immediate, every pull is audit-logged, and tokens can't be repointed to another project
- Hand a production token to a DevOps engineer or CI system without creating an Envpilot account for it

<!-- entry -->
---
title: Pro Plans Are Live
version: v1.33.0
date: 2026-07-10
types: [feature]
---

You can now subscribe to Envpilot Pro with a card — real payments, powered by Polar.

### Subscribe to Pro
- Upgrade from the pricing page or your usage page; checkout is handled securely by Polar
- Your plan activates the moment payment completes, and Pro features unlock instantly across web, CLI, and extension

### Hardened for Real Money
- The entire billing pipeline was audited and production-hardened before go-live
- Payment events can never be silently dropped — if activation hits a hiccup, the payment provider automatically retries until your tier is granted
- Webhook processing is verified end-to-end so tier grants can only come from genuine payment events
- Plan changes, cancellations, and grace periods all resolve to the correct tier, even with out-of-order events

<!-- entry -->
---
title: Install the CLI with Homebrew
version: v1.31.0
date: 2026-07-09
types: [feature]
---

The Envpilot CLI is now available via Homebrew — plus a friendlier experience when authentication goes wrong.

### Homebrew Distribution
- `brew install rafay99-epic/apps/envpilot` — one command, no npm required
- The formula updates automatically with every CLI release

### Dedicated Auth Error Page
- Session or token problems in the dashboard now land on a clear, terminal-styled error page with Try Again and Sign In actions — instead of a crash
- Transient sign-in races retry themselves automatically before you ever see an error
- Raw server error details are never shown in production

<!-- entry -->
---
title: Smarter Client Version Enforcement
version: v1.30.0
date: 2026-07-06
types: [improvement]
---

The CLI and VS Code extension now know when they're outdated — and tell you before anything breaks.

### Two-Tier Enforcement
- **Behind the latest version** → a soft "update available" notice; your command still runs
- **Below the minimum supported version** → a clear upgrade prompt before anything runs, instead of a confusing failure against a changed backend
- Version checks fail open on network errors — a flaky connection never locks you out

### Under the Hood
- The CLI checks before your command runs, not after
- The extension shows an update prompt and pauses commands until you're current

<!-- entry -->
---
title: "Auth Overhaul: Server-Verified Identity on Every Surface"
version: v1.30.0
date: 2026-07-06
types: [security]
---

The biggest security release in Envpilot's history — every request from the web app, CLI, and VS Code extension now carries a cryptographically verified identity, and all secret encryption happens inside the backend.

### Verified Identity Everywhere
- The backend no longer trusts any client-supplied user identity — every operation derives who you are from a verified WorkOS AuthKit JWT
- Impersonation by crafted requests is now impossible: the server resolves the actor itself, on every call
- Billing, subscription, and tier information can only be read by the account that owns it

### New CLI & Extension Login: Device Flow
- `envpilot login` now uses the industry-standard device authorization flow — a code appears in your terminal, you approve it in the browser, done
- The CLI and extension hold short-lived access tokens with automatic refresh, instead of long-lived custom tokens
- Signing out a device from the web dashboard now revokes the session remotely — the device's tokens stop working immediately
- All CLI and extension traffic runs over the same authenticated real-time connection as the web app

### Vault Crypto Moved Into the Backend
- Secret encryption and decryption now happen entirely inside the backend — the web server no longer handles vault cryptography
- Revealing a value (the eye icon, diffs) is authorized by reverse-looking-up who owns that exact secret before anything is decrypted — unknown or inaccessible references fail closed
- Zero data migration required: every existing secret keeps resolving byte-for-byte

<!-- entry -->
---
title: "Deletion Becomes Real: 7-Day Trash, Then Permanent Purge"
version: v1.28.0
date: 2026-07-04
types: [feature]
---

When you delete a secret, it is now actually destroyed — a 7-day trash window, then a permanent purge that removes the encrypted value from the vault itself.

### The New Deletion Model
- Deleting a variable or shared account moves it to trash for 7 days
- After 7 days, a daily purge permanently destroys both the database record **and** every backing vault object — including full version history
- Delete dialogs now tell you exactly what will happen: "restorable for 7 days, then permanently deleted, including the stored secret value"

### Restore From Trash
- New "Recently deleted" section on the project page shows trashed variables and accounts with a days-left countdown
- One-click Restore brings an item back — shared accounts gain a restore path for the first time
- Items past the 7-day window can never be restored, so a purge can never race a restore

### Cascade Fixes
- Deleting a project or organization now correctly sweeps its shared accounts too
- A project restored within 7 days keeps its full variable version history

### Performance
- Faster dashboard and search: global search, usage stats, and permission checks now use bounded, indexed reads instead of full-table scans

<!-- entry -->
---
title: "Trustworthy Version Rollback & Error Notifications"
version: v1.27.0
date: 2026-07-04
types: [fix]
---

Variable rollback now restores the actual secret value, not just settings — and the app is honest about the one case where it still can't.

### Trustworthy Rollback
- Every value edit now creates an immutable version snapshot of the real secret value, not just metadata
- Rolling back to a version restores that historical value into the vault, not just settings like environment scoping
- Rollback confirmations now state exactly what was restored (value and settings, or settings only)

### Honest Legacy Disclosure
- Versions created before this release did not retain their historical value, so there is nothing to restore for them
- Rolling back to one of those legacy versions now explicitly restores settings only, and says so, instead of implying a full restore
- This is a one-time limitation from the previous storage model — every version created from this release forward is fully restorable

### Error Notifications
- Actions that fail (permission errors, tier limits, unexpected failures) now surface a toast notification instead of failing silently
- Covers rollback, variable edits, and other mutation flows across the dashboard

<!-- entry -->
---
title: Admin Feature Requests Kanban Board
version: v1.2.0
date: 2026-03-20
types: [feature]
---

Complete rewrite of the admin feature requests page into a professional Kanban board with drag-and-drop, full-screen detail modals, and team feature creation.

### Kanban Board
- Six status columns: Submitted → Under Review → Planned → In Progress → Completed → Declined
- **Drag-and-drop** powered by @dnd-kit — drag cards between columns to update status
- Animated drag overlay with column-matched theming, tilt effect, and target indicator
- Hover-reveal action icons on each card (open detail, delete)

### Full-Screen Detail Modal
- Spacious two-column layout: description, "Move to" status buttons, admin notes on the left; metadata sidebar on the right
- **State management** via Zustand — unsaved admin notes persist across accidental closes
- Dirty-check guard with confirm dialog on backdrop click, Escape, or close button
- "Unsaved changes" indicator next to the Save button

### Team Feature Creation
- "Add Feature" panel with title, description, category, status picker, and admin notes
- Zustand-managed form state with discard confirmation for dirty forms
- Features submitted as "Envpilot Team" on the public roadmap

### Bulk Operations
- "Clear All" button with destructive confirm dialog to mass-delete all feature requests and votes
- Per-card delete with hover-reveal trash icon

### Categorized Migrations UI
- Migrations page grouped into 4 categories: Feature & Tier System, Content Seeding, Destructive, One-Time
- Color-coded category headers with icons, descriptions, and count badges
- Priority ordering within groups, safety badges (safe to re-run / destructive / run once)
- Confirm dialogs for destructive and one-time migrations

<!-- entry -->
---
title: Public Wishlist Collapsible Roadmap
version: v1.7.1
date: 2026-03-20
types: [improvement]
---

The public wishlist roadmap columns (Planned, In Progress, Completed) now collapse to show the first 4 items by default.

- "Show N more" / "Show less" toggle with column-colored styling
- Smooth expand/collapse transitions
- Prevents the roadmap from becoming overwhelming as features accumulate

<!-- entry -->
---
title: Feature Request Seed Data
version: v1.2.0
date: 2026-03-20
types: [improvement]
---

Added seed data for 18 planned team features based on FEATURES.md, available as a one-click migration.

- 14 planned features: GitHub CI/CD, VS Code Marketplace, secret rotation, Docker injection, env diff, Slack notifications, and more
- 2 in-progress features: Webhook events, project-level .env templates
- 2 under-review features: GraphQL API, multi-region vault replication
- Idempotent seeding — safe to run multiple times without duplicates

<!-- entry -->
---
title: "Dynamic Feature Registry & Tier Enforcement"
version: v1.7.0
date: 2026-03-19
types: [feature]
---

Fully dynamic, database-driven feature registry replacing all hardcoded feature flags. Every gatable feature in the platform is now managed through a central registry.

### How It Works
- **18 platform features** registered with key, display name, value type, category, and defaults
- **Resolver chain**: org → createdBy → userTiers → grace period → tierFeatures → defaults
- **Backend enforcement**: `checkBooleanFeature` and `checkNumericLimit` helpers in Convex mutations
- **Frontend enforcement**: `<FeatureGate>` component and `useFeatureGate` hook
- **Auto-bypass**: All enforcement disabled when Tier Enforcement admin toggle is OFF

### Features Gated
- Version history, bulk delete, granular permissions, custom branding
- Keyboard shortcut customization, analytics retention, audit log retention
- SSO, priority support, and all resource limits (projects, variables, members)

### Dynamic Pricing Page
- Feature comparison table populated from the database
- Terminal-themed UI matching the landing page

### Grace Period Support
- Banner component warns users when their tier is about to expire
- Resolver respects grace periods before downgrading feature access

<!-- entry -->
---
title: Sitemap Authentication Fix
version: v1.6.0
date: 2026-03-18
types: [fix]
---

Fixed sitemap.xml and robots.txt returning 401 errors to search engine crawlers.

The auth middleware was blocking unauthenticated access to these routes. Added both paths to `unauthenticatedPaths` so Google Search Console and other crawlers can access them.

<!-- entry -->
---
title: BotID API Protection
version: v1.6.0
date: 2026-03-18
types: [security]
---

Vercel BotID bot detection added across 44 API mutation endpoints.

### Coverage
- Variables, projects, organizations, billing, templates, vault, and user operations
- Client-side route config aligned with server-side handlers

### UI Improvements
- Custom dark-themed checkboxes and radios with green accent
- Custom scrollbars and centered full-page loading states
- Integrations settings updated with Cursor, Antigravity, and Open VSX support

<!-- entry -->
---
title: "Dynamic Tiers & Admin Dashboard"
version: v1.6.0
date: 2026-03-18
types: [feature]
---

Replaced hardcoded free/pro tiers with a fully dynamic, database-backed tier system.

### Dynamic Tier System
- New `tierDefinitions` table with name, display properties, pricing, and feature limits
- Tier CRUD endpoints: create, update, delete, seed defaults
- Tier enforcement toggle for pre-alpha mode
- All hardcoded tier types replaced with dynamic string-based tier names

### Admin Dashboard
- Analytics section with platform-wide metrics
- Tier management: create, edit, and delete tiers
- User controls and platform configuration
- All admin panel components properly typed with Convex types

<!-- entry -->
---
title: "SEO & Sitemap Support"
version: v1.6.0
date: 2026-03-18
types: [improvement]
---

Improved search engine visibility with proper SEO infrastructure.

- Dynamic sitemap generation for all 8 public pages with appropriate change frequencies
- `robots.txt` allowing crawling of public pages while blocking protected routes
- Open Graph and Twitter Card meta tags on root layout
- Canonical URLs and Google bot directives with rich snippet support

<!-- entry -->
---
title: Framework Logo Icons
version: v1.5.0
date: 2026-03-18
types: [feature]
---

Projects can now use real framework logos instead of generic icons.

### Supported Frameworks
28+ options including Next.js, Flutter, Convex, Rails, Django, Laravel, Astro, Svelte, Vue, Angular, T3 Stack, PostHog, and more.

### How It Works
- Framework logos stored as `"framework:<type>"` prefix — no schema migration needed
- Inline SVGs for select logos, SVGL CDN for the rest
- Logos render without background color for clean visual distinction

### Project Creation Redesign
- Template selection auto-sets the framework logo
- Single-page master-detail layout: template selector left, sticky form right
- "Switch to custom icon" option for manual selection

<!-- entry -->
---
title: "Server-Side Tier Enforcement"
version: v1.5.0
date: 2026-03-18
types: [security]
---

Moved all tier enforcement from client-side to server-side for security.

- Created separate locked-down `organizationTiers` table
- Polar.sh webhook mutations converted to `internalMutation` with a single public gateway
- Replaced client-side `NEXT_PUBLIC_ENFORCE_TIER_LIMITS` with server-side `ENFORCE_TIER_LIMITS`
- All API routes and React components now query tier data from the backend
- Data migration to move tier field from organizations table to dedicated table

<!-- entry -->
---
title: Dashboard Analytics with Charts
version: v1.5.0
date: 2026-03-18
types: [feature]
---

Comprehensive analytics dashboard with 6 visualization sections.

### Charts
- **Activity Overview** — daily event area chart
- **Most Active Projects** — event count bar chart
- **Variable Changes** — stacked bar chart (create/update/delete per project)
- **Top Team Members** — user activity horizontal bar chart
- **Security Insights** — security metrics card grid
- **Resource Breakdown** — resource type donut chart

### Access Control
- Analytics restricted to admin and team lead roles
- Members automatically redirected, nav item hidden
- Optimized to single unified query (eliminates duplicate data fetches)

<!-- entry -->
---
title: TanStack Query Integration
version: v1.4.0
date: 2026-03-17
types: [improvement]
---

Replaced ad-hoc fetch patterns with structured data fetching via TanStack Query v5.

- Typed API client with centralized error handling
- Query hooks for all endpoints with proper cache invalidation
- Type-safe query key factory for cache management
- Smart retry: 4xx never retries, 5xx/network retries once
- Three-layer Sentry integration: network failures, query errors, breadcrumbs
- Error pages only show when truly no cached data exists

<!-- entry -->
---
title: "Keyboard Shortcuts & Bulk Operations"
version: v1.4.0
date: 2026-03-17
types: [feature]
---

Customizable keyboard shortcuts and bulk variable management.

### Keyboard Shortcuts
- 10 built-in shortcuts for navigation, actions, and selection
- Rebindable in Settings > Customization tab
- Bindings sync across devices via Convex database
- Help dialog accessible via `Shift+?`

### Bulk Operations
- Multi-select with checkboxes on variable rows
- Floating action bar for bulk deletion with RBAC enforcement
- Select all / deselect all controls

### Other
- Favorite projects with star toggle and sort option
- Enhanced audit log export with date range presets (24h, 7d, 30d, 90d, all time)

<!-- entry -->
---
title: Environment Diff View
version: v1.4.0
date: 2026-03-17
types: [feature]
---

Compare environment variables across dev, staging, and production with a GitHub-style diff interface.

- Side-by-side comparison with inline difference highlighting
- Expandable detail panels for each variable
- Global reveal toggle for on-demand batch decryption
- "Compare" button added to project header
- Mobile responsive card-based layout
- Smooth Framer Motion animations for loading, filtering, and expanding

<!-- entry -->
---
title: "Multi-Project Support & Sync Command"
version: v1.3.0
date: 2026-03-17
types: [feature]
---

Multi-project workflows for both CLI and VS Code extension, plus a new one-command setup.

### CLI — New Commands
- **`envpilot sync`** — one command does everything: login, select org/project/env, pull variables, protect files, install commit guard
- **`init --add`** — link additional projects (admin/team_lead only)
- **`envpilot unlink`** — remove a linked project
- **`pull --all`** / **`pull --project`** — pull all or specific linked projects
- **`push --project`** — push to a specific linked project
- **`switch --active`** — switch between linked projects
- **`list linked`** — show all linked projects

### VS Code Extension
- Multi-project linking for admin and team lead roles
- Project picker UI for ambiguous actions
- Status bar, tree view, and sync flows handle multiple linked projects

### Security
- Pre-commit hook blocks all `.env*` files from being committed (worktree-aware)
- Role-based file protection: `chmod 444` for non-admin/team_lead roles
- Default output changed to `.env.local` for consistency

<!-- entry -->
---
title: Update Notification System
version: v1.3.0
date: 2026-03-16
types: [feature]
---

Version checking is now active across all client surfaces.

- **Web dashboard**: Terminal-themed notification banner, polls every 5 minutes
- **CLI**: Update notice after commands (throttled to once per hour)
- **VS Code extension**: Info notification on activation (throttled daily)

All checks are non-blocking and fail silently on network errors.

<!-- entry -->
---
title: Sentry Error Tracking
version: v1.3.0
date: 2026-03-16
types: [feature]
---

Centralized error tracking across all three client surfaces via Sentry.

### Coverage
- **Web app**: Browser, server, and edge initialization with error boundary integration
- **CLI**: Async error handling with Sentry flush before process exit
- **VS Code extension**: Command wrapping with error capture and sourcemap generation
- **API routes**: All errors captured via `handleApiError()`

### Privacy
- `beforeSend` hooks scrub secrets, tokens, authorization headers, and file paths
- Free tier optimization: sampling and session replay disabled
- Expected errors (auth redirects, validation) filtered from reporting

<!-- entry -->
---
title: Organization Switching Fix
version: v1.2.0
date: 2026-03-16
types: [fix]
---

Eliminated 502 Bad Gateway errors when switching between organizations.

### Root Cause
Race condition between cookie update, React state, and server-side Convex queries caused doubled requests during org transitions.

### Fix
- Removed redundant `router.refresh()` from org switcher
- Added 100ms delay before navigation for auth state propagation
- Auto-retry (up to 2 attempts) in error boundaries for transient failures
- Graceful error handling in dashboard layout for Convex query failures

<!-- entry -->
---
title: "Project & Organization Lifecycle Management"
version: v1.2.0
date: 2026-03-16
types: [feature]
---

Complete lifecycle management for projects and organizations.

### Organization Operations
- **Ownership transfer** — preserves all data (projects, variables, members, settings)
- **Organization deletion** — full cascading cleanup of all related data
- Branded email notifications for ownership transfers and membership changes

### Project Operations
- **Project deletion** with cascading cleanup (variables, versions, permissions, tokens)
- **Project move** between organizations with data preservation
- **Variable export** in `.env` and `.json` formats, filtered by environment

### Navigation Redesign
- Collapsible sidebar with smooth transitions
- Context-aware navigation: org-level vs project-level items
- Org admins shown in project members list with "implicit access" badge

### Global Search (Cmd+K)
- Vercel-style command palette for searching variables across all organizations
- Full RBAC enforcement — users only see variables they have access to
- Environment filter chips, keyboard navigation, debounced search

### Account Settings
- Profile save, session management with bulk revocation
- Notification preferences with 4 toggle categories
- Connected account info card

<!-- entry -->
---
title: "Tier Limits Enforcement & Usage Dashboard"
version: v1.2.0
date: 2026-03-15
types: [feature]
---

Introduced the tier limits enforcement system with a usage dashboard.

### Tier Limits
- **Free tier**: 3 projects, 50 variables, 3 team members
- **Pro tier**: Unlimited (coming soon)
- Server-side enforcement in Convex mutations with clear error messages
- Client-side UI gates with upgrade prompts
- Feature flag to disable enforcement during pre-alpha (`ENFORCE_TIER_LIMITS`)

### Usage & Plan Dashboard
- Resource meters showing current usage vs limits
- Per-project variable breakdown
- Feature availability matrix per tier
- Zustand store with WebSocket-synced caching to reduce database pressure

### CLI & Extension
- New `envpilot usage` command showing tier status and resource consumption
- Usage endpoints for both CLI and VS Code extension

### VS Code Extension Sign-In Fix
- Fixed critical bug where empty server URL config produced `file:///` URLs instead of HTTP
- Clipboard-first URL opening — always copies the auth URL before attempting to open browser

<!-- entry -->
---
title: "Pagination, Animations & Audit Logs"
version: v1.1.0
date: 2026-03-10
types: [feature]
---

Comprehensive UX polish across the dashboard.

### Pagination & Animations
- Client-side pagination (10 per page) with smooth staggered entrance animations
- Applied across 7 dashboard list views: projects, variables, orgs, audit logs, members, and more
- Terminal-styled pagination controls with page indicators

### Variable Operations
- Eye button reveals encrypted values via Vault API (decrypt on demand)
- Copy button for revealed values
- Edit variable modal converted to drawer style for consistency
- Delete confirmation dialogs

### Audit Logs (Now Live)
- Connected to real Convex backend with server-side pagination
- Summary stats: total events, security events, sensitive access count
- Filter by category and date range
- CSV export of current view, JSON export of full date range
- Animated rows with severity color coding

<!-- entry -->
---
title: "Session Management & Copy Protection"
version: v1.1.0
date: 2026-03-10
types: [security]
---

New session management dashboard and security hardening across all clients.

### Session Management
- Expandable sessions panel showing active CLI and extension sessions per team member
- Selective revocation of individual tokens with real-time cleanup
- Email notifications sent to affected users on revocation

### Security Fixes
- **Critical**: CLI tokens are now properly revoked when a member is removed from the organization
- Copy/paste blocking for protected `.env` files (non-writable roles)
- Synced secrets automatically deleted when the VS Code extension deactivates

### Backend
- New Convex mutations for session queries and revocation with full audit logging
- Real-time permission revocation events via WebSocket subscriptions

<!-- entry -->
---
title: Organization Context Sync Fix
version: v1.1.0
date: 2026-03-10
types: [fix]
---

Fixed a critical bug where projects created in one organization would silently land in a different organization.

### Root Cause
React state wasn't updating when the active organization cookie changed, causing a stale org context during project creation.

### Fix
- Event-driven auth state sync via custom DOM events on cookie change
- Org context refresh on navigation and project creation
- Active org name indicator added to project form for visual confirmation
- `organizationId` now explicitly passed through all API calls across web, CLI, and extension

<!-- entry -->
---
title: "Lucide Icons, Slug URLs & Variable Creation Drawer"
version: v1.1.0
date: 2026-03-10
types: [feature]
---

Three major UX improvements to the web dashboard.

### Lucide SVG Project Icons
- Replaced emoji-based project icons with Lucide React SVGs
- Consistent rendering across all platforms and browsers
- Legacy emoji mapping preserved for backward compatibility

### Slug-Based Organization URLs
- URLs now use human-readable slugs instead of database IDs
- Example: `/organizations/my-org` instead of `/organizations/kd72yqb94a0f...`
- Server-side slug resolution — internal systems still use Convex IDs

### Variable Creation Drawer
- Vercel-style slide-out drawer replaces the centered modal
- Single-variable entry and bulk `.env` paste modes
- Real-time parsing, preview, and per-entry error handling
- `Cmd/Ctrl+K` keyboard shortcut to open

<!-- entry -->
---
title: "Project-Level RBAC Across All Clients"
version: v1.0.0
date: 2026-03-10
types: [feature]
---

Completed project-level RBAC propagation to CLI, VS Code extension, and web dashboard.

### Server-Side Enforcement
- All variable write endpoints enforce project-level roles
- Hard blocks for viewers, request workflows for developers
- Project managers can approve variable requests for their projects

### Client Updates
- CLI commands display project roles alongside org roles
- VS Code extension shows roles in tree view headers
- Dashboard sidebar shows pending requests badge for admins and team leads
- CLI default API URL set to production (`envpilot.dev`)

<!-- entry -->
---
title: "Project-Level RBAC"
version: v1.0.0
date: 2026-03-10
types: [feature]
---

Extended access control from organization-level to project-level with three tiers.

### Project Roles
- **Viewer** — Read-only access to assigned projects
- **Developer** — Can submit variable change requests
- **Manager** — Full project control, can approve variable requests

### Changes
- Members now see only projects they're explicitly assigned to
- Admins can restrict whether team leads can create projects
- Projects and roles can be assigned during team member invitation
- Email delivery now shows visible error feedback instead of failing silently

<!-- entry -->
---
title: "CLI Role Awareness & Safety Checks"
version: v1.0.0
date: 2026-03-10
types: [feature]
---

Added role-based access control awareness to the CLI, completing the backend enforcement already in place.

### Role Awareness
- CLI displays user's role per organization
- Pre-push warnings for members with confirmation prompt
- Enhanced feedback for pending requests
- Member-specific notices on pull/list operations

### Safety Checks
- Blocks push/pull if `.env` files are tracked by git
- Auto-suggests `git rm --cached` commands
- Warning on init if `.env` files are already tracked

### Release Infrastructure
- Standalone binary builds for 5 platforms (macOS arm64/x64, Linux x64/arm64, Windows x64)
- Curl install script with automatic platform detection

<!-- entry -->
---
title: "VS Code Extension Build-Time Configuration"
version: v1.0.0
date: 2026-03-10
types: [improvement]
---

Replaced hardcoded localhost URLs in the VS Code extension with build-time environment injection.

- `ENVPILOT_SERVER_URL` environment variable injected at build time via esbuild
- Falls back to `http://localhost:3000` for local development
- Users can override via VS Code setting `envpilot.serverUrl`
- Enables publishing to the VS Code Marketplace without localhost dependencies

<!-- entry -->
---
title: Public Pages Redesign
version: v1.0.0
date: 2026-03-10
types: [improvement]
---

Extended the terminal-dark theme across all public-facing pages.

### Pages Updated
- **Changelog** — Terminal-style filter buttons with timeline display
- **Wishlist** — Feature request cards with upvote functionality and Kanban roadmap view
- **Privacy Policy** — Sticky sidebar TOC with active section highlighting, covers GDPR, CCPA, and Asia-Pacific regulations
- **Terms of Service** — Same interactive sidebar navigation
- Consistent green accents, monospace fonts, and command-style labels throughout

<!-- entry -->
---
title: Convex Production Deployment Automation
version: v1.0.0
date: 2026-03-10
types: [improvement]
---

Automated Convex backend deployments to production.

- GitHub Actions workflow automatically deploys Convex functions when `convex/` files change on main
- Environment variables declared in `turbo.json` to resolve Vercel build warnings
- Uses `CONVEX_DEPLOY_KEY` secret for secure automated deployments

<!-- entry -->
---
title: "VS Code Extension Dashboard & Commit Guard"
version: v1.0.0
date: 2026-03-09
types: [feature]
---

Major VS Code extension upgrade with three new features.

### Webview Dashboard Panel
- Terminal-inspired dark UI matching the web app
- Project stats: linked projects, directories, variable counts
- Directory cards with sync status and quick action buttons

### Dual-Layer Env Commit Guard
- **Layer 1**: Auto-unstages `.env` files via Git Extension API
- **Layer 2**: Pre-commit hook prevents `.env` commits from outside VS Code
- Both layers are idempotent and respect existing hooks

### Enhanced Tree View
- CodeLens annotations above `.env` files showing sync status and variable counts
- Directory icons color-coded by sync staleness (green < 1hr, amber > 1hr, gray never)
- Structured logging with timestamps via shared output channel

<!-- entry -->
---
title: "Terminal-Themed Landing Page"
version: v1.0.0
date: 2026-03-09
types: [feature]
---

Launched the production landing page with a terminal-inspired dark theme.

### Design
- 10 different landing page variants explored — terminal theme selected as the final design
- Real CLI commands integrated with accurate flags and descriptions
- Comprehensive documentation page covering CLI, VS Code Extension, Web Dashboard, Security, and RBAC
- Pricing section with free alpha tier and upcoming pro tier
- All icons standardized to Lucide React for professional consistency

<!-- entry -->
---
title: "WebSocket-Based Extension & Backend Security Audit"
version: v1.0.0
date: 2026-03-09
types: [security]
---

Replaced HTTP polling in the VS Code extension with persistent WebSocket subscriptions — reducing API costs from ~744 calls/hour/user to near-zero.

### Performance
- Revocation detection and variable metadata monitoring now use reactive Convex WebSockets
- Fixed N+1 queries in audit logs, permissions, project access, and invitations
- Added database indexes for audit log filtering and scheduled cleanup

### Security Hardening
- User search scoped to organization level (prevents cross-org enumeration)
- CLI session codes strengthened: 12 characters, 5-minute expiry
- Rate limiting with token bucket and fixed window strategies
- Cron jobs for automatic cleanup of expired tokens and sessions

<!-- entry -->
---
title: "Rebrand: ENV Connect → Envpilot"
version: v1.0.0
date: 2026-03-09
types: [breaking]
---

Complete rebrand across the entire platform — 60+ files updated.

### What Changed
- Package names: `@env-connect/*` → `@envpilot/*`
- CLI binary: `env-connect` → `envpilot`
- Config directory: `.envconnect` → `.envpilot`
- Domain: `envconnect.app` → `envpilot.dev`
- All user-facing text, metadata, cookie names, and email templates updated
- VS Code extension: ~80 command IDs and configuration sections renamed

<!-- entry -->
---
title: "Monorepo Migration with Bun & Turborepo"
version: v1.0.0
date: 2026-03-09
types: [breaking]
---

Restructured the entire codebase from a flat directory layout into a unified monorepo.

### Architecture
- Web app, CLI, and VS Code extension moved into `apps/`
- Shared configuration packages (TypeScript, ESLint, Prettier) in `packages/`
- Convex backend remains at root (required by Convex CLI)

### Tooling Changes
- **Package manager**: npm → Bun (faster installs, native workspace support)
- **Build orchestration**: Turborepo with task pipelines for build, dev, lint, typecheck
- **ESLint**: Migrated to ESLint v9 flat config with shared presets
- **CLI**: Upgraded from Zod v3 to Zod v4

### Import System
- All 111 relative Convex imports replaced with `@convex/*` path alias
- Single `.env.local` at monorepo root with symlink to `apps/web/`

<!-- entry -->
---
title: "Org-Scoped Workflow Hardening"
version: v0.1.0
date: 2026-03-09
types: [security]
---

Comprehensive hardening pass across the entire platform for organization-scoped security.

### Member Variable Request Workflow
- Members can no longer directly modify variables — they submit requests instead
- Full request lifecycle: pending → approved / rejected / cancelled
- Complete audit trail for every request state change

### Access Control
- Enforced member read-only behavior with request-based write access
- CLI and extension tokens are now automatically revoked when a membership is removed
- Org-scoped routing hardened across all dashboard and API flows

### VS Code Extension — Read-Only Enforcement
- After syncing `.env.local`, member files are set to read-only (`chmod 444`)
- File watchers detect edits, show a warning notification, and automatically revert changes
- New "Request Variable" command lets members submit access requests from the editor
- Pending requests visible in the Variables tree view

<!-- entry -->
---
title: Initial Platform Launch
version: v0.1.0
date: 2026-03-07
types: [feature]
---

Envpilot is live with its foundational architecture — a secure environment variable management platform with three client surfaces.

### Web Dashboard
- Organization and project management with full CRUD operations
- Environment variable management with development, staging, and production scoping
- Team member invitation and management system
- Real-time data via Convex database with reactive queries

### CLI Tool
- `envpilot login` — authenticate via browser-based OAuth
- `envpilot init` — initialize and link a project directory
- `envpilot pull` — download environment variables to `.env` file
- `envpilot push` — upload local environment variables to the platform
- `envpilot list` — view all variables for the current project
- `envpilot switch` — switch between environments (dev/staging/prod)
- `envpilot logout` — end the current session

### VS Code Extension
- Authenticate directly from the editor
- Link projects and sync `.env` files
- View variables in the sidebar tree view

### Security
- All secrets encrypted via WorkOS Vault (AES-256) — Convex only stores vault reference IDs, never plaintext
- Authentication via WorkOS AuthKit (email + Google OAuth)
- Three-tier RBAC: Admin, Team Lead, Member
