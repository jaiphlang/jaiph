# jaiphlang standard library

Install it with `jaiph install jaiphlang` and import a module as `jaiphlang/<module>` (see [Use & publish a library](../../../docs/libraries.md)). Each module's header comment documents its defs.

| Module | What it gives you |
| --- | --- |
| `artifacts.jh` | `save(path)` copies workspace files into the run's `artifacts/` directory. |
| `claude.jh` | `ensure_usage()` waits until the Claude session usage is at or below 90%. |
| `gh_actions.jh` | Waits for and reads GitHub Actions CI runs (needs `GITHUB_TOKEN` granted). |
| `git.jh` | Git worktree checks, commit and push steps. |
| `queue.jh` | Task queue over `.jaiph/queue-state.md`. |
| `usage.jh` | `usage(backend)` reads how much of an agent credential's plan is left and returns a `Usage` record: `backend`, `logged_in`, `quota { session, week }` in percent used, `resets_at` / `week_resets_at` (ISO 8601), per-model weeks in `models`, `via`, and `error` when `logged_in` is false. A failed reading or a timeout is a result, never a failed step. |
| `usage_types.jh` | The `Usage`, `Quota` and `ModelWeek` types alone. Import it to declare a `Usage` parameter without granting the reader's `use` keys. |

`usage.jh` asks for `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `CURSOR_API_KEY`, `OPENAI_API_KEY`, `JAIPH_USAGE_CLAUDE_CMD`, `JAIPH_USAGE_CURSOR_CMD` and `JAIPH_USAGE_TIMEOUT`. `jaiph run` needs every one granted, so pass `--env KEY` for the ones you have and `--env KEY=` for the rest. `usage.test.jh` shows how to run its tests with stand-in commands.
