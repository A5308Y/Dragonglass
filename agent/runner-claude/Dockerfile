# Claude Code itself, on a Claude plan. Python, git, curl and ripgrep are there for the commands
# Claude runs. Built from the `agent` folder, for the ask_human tool it shares with Codex.
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 python3-venv git curl ca-certificates ripgrep \
  && rm -rf /var/lib/apt/lists/*

# The version the runner was written and tested against; its optional dependency brings the Linux binary.
RUN npm install -g @anthropic-ai/claude-code@2.1.358

WORKDIR /opt/runner
COPY runner-claude/run.mjs runner-codex/ask-human-mcp.mjs ./

RUN mkdir -p /workspace /session && chown node:node /workspace /session
USER node
ENV HOME=/home/node CLAUDE_CONFIG_DIR=/session
WORKDIR /workspace
ENTRYPOINT ["node", "/opt/runner/run.mjs"]
