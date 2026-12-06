# Commands and skills

Run project commands from the repository root. `mini-trellis --help`, `<command> --help`, and `mini-trellis mem help` show the installed CLI's reference.

## Project commands

| Command | Purpose | Options |
| --- | --- | --- |
| `init` | Create project knowledge directories and agent integration files | `-u, --user <name>`, agent flags, `-y`, `-f`, `-s` |
| `migrate` | Convert a Trellis installation | `--dry-run`, `-y`, `--opencode-version <version>` |
| `upgrade` | Update the global CLI and refresh the current initialized project | `--dry-run`, `--tag <tag-or-version>` |
| `refresh` | Update managed project files | `--dry-run`, `--json`, agent flags, `--opencode-version <version>` |
| `doctor` | Inspect configuration, files, and the last observed hook result | `--json` |
| `platforms` | List configured agents | `--json` |
| `uninstall` | Remove the project's integration and all of `.trellis/` | `--dry-run`, `-y` |

Init and refresh accept `--claude`, `--codex`, `--cursor`, `--trae`, `--opencode`, `--pi`, `--omp`, `--kiro`, `--dsh`, `--codebuddy`, `--zcode`, `--antigravity`, and `--droid`. OpenCode also accepts `--opencode-version 1|2`.

For init, `-y` accepts defaults, `-s` skips existing files, and `-f` overwrites existing files. Prefer ordinary init and review its prompts when adding an integration. Refresh applies normal managed updates directly; replacements requiring confirmation are listed in one `[y/N]` prompt. See [upgrade and refresh](upgrade.md).

**Uninstall deletes knowledge under `.trellis/`, including spec, research, and journals.** Back up the content first and inspect `uninstall --dry-run`. See [upgrade and removal](upgrade.md).

## Memory commands

| Command | Reads | Typical use |
| --- | --- | --- |
| `mem recall "query"` | Project documents by default | Find a decision or rule |
| `mem read "ref" ["ref" ...]` | Sources referenced by recall | Expand one or more excerpts |
| `mem list` | Local session metadata | Select a session |
| `mem search "keyword"` | Local conversation text | Find the discussion |
| `mem context <session-id>` | Selected conversation turns | Read a bounded excerpt |
| `mem extract <session-id>` | Cleaned conversation | Review or export a session |
| `mem projects` | Known local projects | Find the project path |

<a id="mem-options"></a>
## Memory options

| Option | Applies to | Meaning / default |
| --- | --- | --- |
| `--cwd <path>` | recall, read, list, search, context, extract | Choose the project; defaults to the working directory |
| `--docs-dir <path>` | recall, read | Add a Markdown directory under the project root. Repeat to add more. |
| `--project-dir <path>` | recall, read | Include a subproject's default document sources. Repeat to add more. |
| `--source docs\|history\|all` | recall | Project documents (default), supported conversations, or both |
| `--platform <name>` | recall and session commands | `claude`, `codex`, `opencode`, `pi`, `droid`, `antigravity`, or `all`; defaults to all |
| `--global` | list, search, context, extract | Include all projects; recall rejects this option |
| `--since`, `--until` | Session selection | Inclusive date bounds (`YYYY-MM-DD`) |
| `--limit N` | recall, list, search, projects | Defaults: recall 3, list/search 50, projects 30 |
| `--grep "words"` | context, extract | Match turns; multiple words use AND |
| `--turns N` | context | Matching turns to return; default 3 |
| `--around N` | context | Neighboring turns per match; default 1 |
| `--max-chars N` | recall, read, context | Output budget; defaults 3000 / 4000 / 6000 |
| `--include-children` | search, context | Merge OpenCode V1, Droid, or Antigravity child sessions into parents |
| `--phase <name>` | extract | `brainstorm`, `implement`, or `all`; defaults to all |
| `--json` | All memory commands except help | Machine-readable output |

The platform filter applies to history in `--source history` and `--source all`. Dates filter session commands, not the unified recall results. Read accepts refs from the selected project. Extract is unbounded and does not use `--max-chars`.

```bash
mini-trellis mem recall "callback retries" --limit 5 --max-chars 5000
mini-trellis mem list --platform codex --json --limit 10
mini-trellis mem context <full-session-id> --platform codex --grep "retry" --turns 3
mini-trellis mem search "callback" --cwd /path/to/project
```

### Documents in multiple checkouts

From the workspace root, add the subprojects for the current task.

```bash
mini-trellis mem recall "pipeline parallel" \
  --project-dir my_work --project-dir worktrees/candidate
mini-trellis mem read "<ref>" \
  --project-dir my_work --project-dir worktrees/candidate
```

Each subproject uses its own default entry points, Markdown link rules, and Git ignore rules.
Use `--docs-dir my_work/reports` to scan an extra report directory recursively.
Save the projects and directories you search regularly in `.mini-trellis-docs.json` at the workspace root.

```json
{
  "projects": ["my_work", "vllm-omni"],
  "docs": ["my_work/reports"]
}
```

The original array format still configures `docs`. Command options add to these lists.
Input paths and result paths are relative to the workspace root. Pass the same temporary
options to `mem read` when expanding a reference.

<a id="skills"></a>
## Agent skills

These are instructions used inside the coding agent, rather than additional `mini-trellis` CLI subcommands.

| Skill | Use it for |
| --- | --- |
| `mini-trellis-remember` | Update the topic and record the session with links and verification |
| `mini-trellis-update-spec` | Maintain a durable project convention |
| `mini-trellis-session-insight` | Organize selected conversations or text exports into project documents |

| Agent | Recording entry |
| --- | --- |
| Claude Code / OpenCode | `/mini-trellis:remember` |
| Codex / ZCode | `$mini-trellis-remember` or the named skill |
| Pi / OMP / Kiro / Antigravity / Droid / Trae | `/mini-trellis-remember` |
| Cursor / DeepSeek Harness | `mini-trellis-remember` skill |
| CodeBuddy | Named skill; CLI also supports `/mini-trellis:remember` |

Use the other skills by name in your request. See [Agent setup](agents.md) for integration-specific configuration.
