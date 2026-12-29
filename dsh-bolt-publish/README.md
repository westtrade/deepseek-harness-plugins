# dsh-bolt-publish

Adds two composer buttons to chats whose working directory is a Bolt project:

- **Коммит/пуш** — asks the session's selected model for one Conventional Commit title, then directly runs the publish script.
- **+ выкатить** — the same direct flow followed by `make deploy`.

The buttons do not submit a task to the chat agent. Their authenticated Host route makes a standalone LLM request using the session's selected provider/model, then runs `scripts/publish.sh` with an argument array (no shell interpolation of the commit title). The script stages all changes, commits when needed, pushes the current branch, and only then optionally runs `make deploy`. It never force-pushes.

## Requirements

- Root `composer.json` has a `require` entry ending in `/bolt`.
- The Git remote and credentials are already configured.
- Deployment uses the project's existing `make deploy` target.

## Install

```sh
dsh plugin --profile <name> add "github:westtrade/deepseek-harness-plugins#main&path:/dsh-bolt-publish"
```

For a local checkout, add `/home/io/workspace/deepseek-harness-plugins/dsh-bolt-publish` instead.

## Test

```sh
npm test
```

The tests use fake `git` and `make` executables; they never push or deploy a real project.
