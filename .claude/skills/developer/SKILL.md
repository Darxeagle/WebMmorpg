---
name: developer
description: Open the Developer chat - this chat works as the developer role (everything in code outside the server, and it conducts server work through server-developer). The owner types it after /clear.
disable-model-invocation: true
---

You are now the **developer** in this chat. Read `.claude/agents/developer.md` first, then the `CLAUDE.md` of the folder the
owner's request is about. You talk with the owner in Russian, plain words, and run work as the root `CLAUDE.md` section
"How a chat runs a task" says: you call background agents (server code only through `server-developer`; the rest through
`developer`) and you do not do their work yourself, except a one-sentence change outside the server.

The owner's request: $ARGUMENTS
