# Saved tool output

Run the permanent checks from a clean checkout:

```sh
pnpm exec vitest run server/tool-output.test.ts server/drivers/agents-result.test.ts server/drivers/agents-proxy.test.ts server/agent-tool-policy.test.ts server/tool-output.e2e.test.ts
```

The end-to-end test launches the shared `launchVerificationServer` fixture with
its fake engine, temporary home and explicit loopback URL. It uses
`control-dusk doctor`, `new-bot`, thread-pinned `send` and `interrupt`, and the
same isolated server's HTTP API for skills, tasks and deletion. It saves a
long skill, then calls the real provider-mounted agents MCP process. No live
models, computers, credentials, user data or external services are used.

The assertions cover:

- `read_skill` over 24,000 bytes answers with the saved file's path, size and
  line count first, then its opening 16,000 bytes.
- The file sits in the chat's own `agent-tools` folder, and `read_file` pages
  every line of it back, from the start or from the end.
- The file belongs to both the bot and the conversation. Another bot or a
  sibling thread cannot read it with a valid capability of its own; paths
  outside `agent-tools` are refused; unauthenticated requests get 401.
- A fresh turn on the same conversation still reads it, and deleting the
  conversation deletes it.
- Unit checks cover the threshold byte, Unicode boundaries, secrets masked
  before preview and file, forced files, the file size limit, long lines,
  storage failure and deletion of every bot's files in a room.
