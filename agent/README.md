# Delegating a Project tree to an agent

An agent works on a copy of one Project tree inside a sandbox: it can reach the
internet but nothing on your Mac or network, never holds the API key, can ask you
questions, and adds its results to the Project Material.

## From Dragonglass

1. Put your Anthropic API key in the macOS Keychain (it never goes into the vault):
   `security add-generic-password -a "$USER" -s dragonglass-agent -w`
2. In Dragonglass's settings, under **Agent delegation**, set **Agent kit folder** to this
   folder. Docker Desktop has to be running.
3. On a Project, choose **Delegate to agent…** from its menu or its page. Choose Claude or
   a local model; a local model may read either the Project's tree, with internet access,
   or the whole vault, offline. The dialog lists every file the agent will get; say what
   you want done, set a budget for Claude, and start. For local runs, set the model
   server (and its key's Keychain item, if it needs one) under **Agent delegation**.

The run carries on in the background, also when Obsidian is closed. The Project's page
shows its status and cost, and its questions with a place to answer them. A Waiting
Action "Agent: …" stands for the run in the Project; while the agent waits for you it
reads "Agent asks: …" and is flagged for follow-up, and it is done when the run ends. When it ends,
everything in its outbox is copied into the Project Material under
`Agent runs/<date> <title>/`, including `REPORT.md`; nothing of yours is changed.

Run folders live in `~/Library/Application Support/Dragonglass/agent-runs` unless the
settings say otherwise. The rest of this page describes the sandbox and running it by hand.

## How it fits together

```
agent/runs/<name>/
  input/      you copy the tree's material here; the agent can only read it
  outbox/     the agent writes its results here, as new files
  exchange/   questions/ and answers/, transcript.jsonl, result.json
  logs/       requests.jsonl: every request the agent made to the outside
```

Two containers (`compose.yaml`):

- **agent** runs the Claude Agent SDK (`runner/run.mjs`). It is on an internal network
  with no route out, runs as a non-root user with a read-only system disk, and sees only
  the three run folders above.
- **proxy** (`proxy/proxy.mjs`) is its only way out. It holds your API key and adds it to
  Claude API calls, tunnels other HTTP(S) traffic to public addresses on ports 80 and 443,
  refuses your Mac and local network, and logs every request. For HTTPS it sees the host,
  not the content.

The agent can still send what it was given to any public site. That is the accepted risk
for now: only delegate trees that aren't sensitive, and check `logs/requests.jsonl`.

## Prerequisites

- Docker Desktop (or OrbStack) running.
- An Anthropic API key in your shell: `export ANTHROPIC_API_KEY=...`. It goes to the proxy
  container only.

## Run the sandbox check first

```sh
cd agent
mkdir -p runs/check/{input,outbox,exchange,logs}
cp example/sandbox-check-brief.md runs/check/input/brief.md
echo "A file to read." > runs/check/input/sample.md
RUN_DIR=./runs/check docker compose run --rm --build agent
```

When it asks its question, answer from a second terminal. This is a shell command, not
something in Obsidian yet, and it has to run in the `agent` folder:

```sh
cd path/to/dragonglass/agent
node scripts/answer.mjs runs/check                  # shows open questions
node scripts/answer.mjs runs/check <question id> "Green"
```

The agent keeps waiting until it gets an answer (4 hours by default), so you can answer
any time while the run is going.

Afterwards read `runs/check/outbox/REPORT.md`, check `runs/check/logs/requests.jsonl`,
and stop the proxy with `docker compose down`.

## Delegate a real sub-project

1. `mkdir -p runs/<name>/{input,outbox,exchange,logs}`
2. Copy the tree into `runs/<name>/input` by hand:
   - the sub-project's note and the notes of every Project below it (`GTD/Projects`)
   - their Actions (`GTD/Actions`, those whose `project_id` is in the tree)
   - their Project Material folders (`support_path`)
   - the files listed in each Project's `linked_files`, and nothing they link to
3. Copy `example/brief.md` to `runs/<name>/input/brief.md` and fill it in.
4. `RUN_DIR=./runs/<name> docker compose run --rm --build agent`

Settings, all optional, as environment variables:

| Variable | Default | |
|---|---|---|
| `AGENT_MODEL` | `claude-opus-5-5` | Model for the run |
| `AGENT_EFFORT` | `high` | `low`, `medium`, `high`, `xhigh` or `max`; Opus 5.5 would otherwise use `medium` |
| `AGENT_MAX_BUDGET_USD` | `5` | Stops the run once its estimated spend passes this |
| `AGENT_MAX_TURNS` | `80` | Stops the run after this many tool round trips |
| `AGENT_ANSWER_TIMEOUT_MINUTES` | `240` | How long `ask_human` waits before the agent carries on |

## Costs

Runs use your API key, billed per token; your Claude subscription doesn't cover them.
Each run writes its estimated cost to `exchange/result.json`, together with the
sub-project it was for (the first line under `## Project` in the brief). To see what
delegating has cost per sub-project:

```sh
node scripts/costs.mjs                                                   # runs started by hand
node scripts/costs.mjs ~/Library/Application\ Support/Dragonglass/agent-runs   # runs from Dragonglass
```

Dragonglass shows the same on each Project's page, per Project and for its whole tree.

The numbers are the SDK's estimates from token counts and list prices; the Claude
Console's usage page is the actual bill. A run you stop by hand shows "cost unknown".

## What Step 0 should tell us

- Whether the SDK works behind the proxy: model calls, WebSearch, WebFetch, curl, pip.
- Whether anything tries to reach the network directly (it would fail: check the report).
- Whether `ask_human` holds up over a long wait.
- What a run costs (`exchange/result.json`) and how useful the outbox is.

## A local model (LM Studio)

`agent-local` runs the same kind of task with a model on your Mac instead of Claude:
our own small agent loop (`runner-local/run.mjs`) talking to LM Studio's
OpenAI-compatible server. It has tools to list, read and search the input, write to the
outbox, run shell commands, fetch URLs, and ask you questions; there is no web search.
Local runs cost nothing, so their result records $0 and the token counts instead.

Setting up LM Studio:

- Load a model with tool-use support, and set its context length to 32k or more.
- Start the server (Developer tab, or `lms server start`) on port 1234, and leave
  "Serve on local network" off. The agent reaches it only through the proxy's `/local`
  route, which goes to `host.docker.internal:1234` and nowhere else on your Mac.
- Keep LM Studio's API key switched on, so other programs on your Mac can't use the model
  server, and hand the key to the proxy only; the agent never sees it:
  `LOCAL_MODEL_API_KEY="$(security find-generic-password -s dragonglass-lmstudio -w)"`
  after storing it with `security add-generic-password -a "$USER" -s dragonglass-lmstudio -T "" -w`.

Check the sandbox with the local model, online and then offline:

```sh
cd agent
mkdir -p runs/local-check/{input,outbox,exchange,logs}
cp example/local-check-brief.md runs/local-check/input/brief.md
echo "A file to read." > runs/local-check/input/sample.md
RUN_DIR=./runs/local-check docker compose run --rm --build agent-local
```

Settings, as environment variables: `LOCAL_MODEL` (default: the first model the server
lists), `LOCAL_MODEL_UPSTREAM` (default `http://host.docker.internal:1234`),
`AGENT_MAX_TURNS` (60), `AGENT_MAX_MINUTES` (120), and `LOCAL_CONTEXT_CHARS` (100000): once
the conversation grows past that many characters, the oldest tool results are shortened.
Keep it well below the model's context length; about four characters make a token.

### smolagents as the harness

`agent-smol` (`runner-smol/run.py`) runs the same kind of task with Hugging Face's
smolagents `CodeAgent` instead of our own loop: the model acts by writing short Python
snippets that call the same tools, so one step can read several files and keep what it
learned in variables, and every `SMOL_PLANNING_INTERVAL` steps (5) it revises its plan. Same
contract, sandbox, proxy and settings as `agent-local`; in Dragonglass choose
"Local model, smolagents" in the Delegate dialog, or by hand:

```sh
RUN_DIR=./runs/local-check docker compose run --rm --build agent-smol
```

smolagents is pinned in `runner-smol/requirements.txt`; its API is marked experimental.

### Qwen-Agent as the harness

`agent-qwen` (`runner-qwen/run.py`) uses Alibaba's Qwen-Agent. It describes the tools to
the model in the format Qwen models are trained on and parses the tool calls out of the
reply itself, so it doesn't depend on the model server understanding the model's tool calls;
it also shortens the conversation to fit `LOCAL_CONTEXT_TOKENS` on its own. Same contract and
tools as the others; choose "Local model, Qwen-Agent" in Dragonglass, or by hand:

```sh
RUN_DIR=./runs/local-check docker compose run --rm --build agent-qwen
```

qwen-agent is pinned in `runner-qwen/requirements.txt`, together with four packages it
imports without declaring them.

### Offline, with the whole vault

`AGENT_OFFLINE=1` cuts the run off from the internet entirely: the proxy then passes only
the local model's route, refuses everything else, and the agent gets no fetch tool. That
is the condition for giving it more than one Project tree to read: whatever it reads
can't leave your Mac. To give it the whole vault, read-only, without Obsidian's settings
(which hold the mail passwords) and the trash:

```sh
mkdir -p runs/vault/{input,outbox,exchange,logs}
rsync -a --exclude .obsidian --exclude .trash "/path/to/your/vault/" runs/vault/input/vault/
cp example/brief.md runs/vault/input/brief.md    # name the sub-project it is for, and the task
AGENT_OFFLINE=1 RUN_DIR=./runs/vault docker compose run --rm --build agent-local
```

Copying reads every file, so notes that iCloud keeps only in the cloud are downloaded
first; for a large vault that takes a while.

## ChatGPT, through Codex

`agent-codex` (`runner-codex/`) runs the task with OpenAI's Codex CLI, signed in with your
ChatGPT plan: runs count against the plan's usage limits instead of costing per token. OpenAI
supports plan sign-ins only in its own Codex, so this is Codex, not a harness of ours around a
ChatGPT model. It asks questions through a small MCP server (`ask-human-mcp.mjs`) that writes
the same `exchange/questions` files as the other runners, has web search, and goes out through
the proxy like everything else. Analytics and update checks are switched off.

**Unlike the other runners, this container holds a credential.** Codex keeps its sign-in in
`CODEX_HOME` (mounted from `CODEX_HOME_DIR`, Dragonglass's own folder, not your `~/.codex`) and
renews it there. The agent can read that folder and has internet access, so a prompt injection
could send the sign-in away. Only delegate trees that aren't sensitive; to end the session,
sign out of all devices on chatgpt.com (Settings → Security) and sign in again.

Sign in once, from Dragonglass (Settings → Agent delegation → Sign in to ChatGPT) or by hand;
Codex shows an address and a code to confirm there:

```sh
mkdir -p runs/codex-login/{input,outbox,exchange,logs}
CODEX_HOME_DIR=./codex-home RUN_DIR=./runs/codex-login docker compose run --rm --build agent-codex login
CODEX_HOME_DIR=./codex-home RUN_DIR=./runs/demo docker compose run --rm --build agent-codex
```

`CODEX_MODEL` picks the model (empty: Codex's default for the plan), and `AGENT_MAX_MINUTES`
stops a run (default 60). Dragonglass runs one Codex run at a time and queues the next, since
all of them share one sign-in. Codex is pinned in `runner-codex/Dockerfile`.

`agent-codex ask` answers one question for the Inbox's processing partner instead of running a
task: `input/prompt.md` in, `exchange/answer.md` out, shaped by `input/schema.json`. It starts in
an empty folder with Codex's read-only sandbox, no approvals, no web search and no MCP servers,
and stops after five minutes. Dragonglass asks one at a time, in the Compose project
`dg-codex-partner`, and not while a Codex run works.

`agent-codex image` creates one picture for a Project's cover: `input/prompt.md` in,
`outbox/image.png` out, as locked down as `ask` and stopped after ten minutes. Codex saves pictures
under `CODEX_HOME/generated_images`; the runner moves the new one out and removes it there.

## On another Mac, through GitHub

Dragonglass can also hand a task to a Mac that never sees the vault, from any device, phones included. A
private GitHub repository carries everything:

```
Dragonglass  →  task, message and the notes you ticked  →  private repository  →  helper  →  container with the agent
             ←  questions, conversation and results     ←                      ←          ←
```

The helper (`handoff/`) runs on the other Mac. Every 30 seconds it looks for tasks, takes only those that your own
GitHub account committed, and starts one container per task. The container sees the message, the notes shared for
that Project and nothing else: not the repository, not the other Mac's files and no key. The proxy adds
the token of your Claude plan to its requests on the way out, so the agent never holds it. Results come back as new files.
The layout of the repository is described in `handoff/layout.mjs`.

Claude works in Claude Code (`runner-claude/`), on your plan's usage limits. Another agent needs an entry in
`handoff/providers.mjs` and a runner that keeps the contract below.

### Setting it up, also on a new Mac

1. Create a **private** repository on GitHub, with a README so that it isn't empty.
2. On the Mac that does the work, install Docker Desktop, Node 22 or newer and Claude Code, clone this repository, and run

   ```sh
   npm run handoff:install
   ```

   It asks for the repository, for a GitHub token (fine-grained, only this repository, “Contents: Read and write”) and for
   the token `claude setup-token` shows. Both stay in this Mac's Keychain. Then it builds the containers and starts the
   helper, which also starts by itself after you sign in.
3. In Dragonglass, under **Settings → Agents on another Mac**, enter the repository and a second GitHub token like the first.
   Secrets don't sync, so every device needs its token once. **Test** shows which agents answer.

Keep the Mac from sleeping while it should work. After an update of this repository, run the install command again; it
asks for nothing it already knows. `npm run handoff:install -- --new-keys` replaces the tokens (Claude's lasts a year), and
`-- --remove` switches the helper off. To retire a Mac, also revoke its tokens on GitHub and on claude.ai. The log is
`~/.dragonglass-handoff/helper.log`.

`settings.json` in the private repository is optional and holds nothing secret:

```json
{ "claude": { "model": "opus", "effort": "high" }, "maxRuns": 2, "maxMinutes": 60, "maxTurns": 150, "answerHours": 72 }
```

## The contract, for other agents later

Dragonglass only relies on the folder layout above: `input/brief.md` plus read-only
material in, new files in `outbox/`, questions and answers as JSON files in
`exchange/questions` and `exchange/answers` (`{ "id", "question" }` and
`{ "id", "answer" }`), and all network traffic through the proxy. Any runner that honours
that can replace `runner/`, including one driving a local model.
