# dsh-better-at

Better `@` file completion for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness).

The shipped `@file` provider hides every path with a dot-prefixed segment (so
`.agent/skills/...`, `.github/...`, `.dsh/...` never appear) and ignores
`.gitignore` entirely. This bundle keeps **the shipped ranking rules verbatim**
and changes only where candidates come from:

- packaged ripgrep enumerates the workspace under your hidden / ignore /
  exclusion switches, so **dot directories participate and `.gitignore` controls
  the noise**;
- the enumerated paths are ranked by `WorkspaceFileSearch.rankCandidates`
  copied from `dsh-file-reference-local` (exact / prefix / substring /
  subsequence scores, directory bonus, deterministic ties), so `@agents.md`
  lists the current directory's file first, then other directories, with files
  in the order you expect from stock DSH;
- directory drill-down, trailing-slash directory mentions, exclusion rules,
  `maxResults` capping and the standard file-reference prompt section are
  unchanged;
- both switches have a settings page.

For example, with hidden paths enabled, `@visual-` offers
`.agent/skills/visual-verification/` as its first candidate.

## Install

```sh
dsh plugin --profile web add github:godot42x/dsh-better-at
```

The bundle patch disables the `file-reference-local` row by id and inserts its
own row, so no manual config editing is needed. Enable it from **Plugins** if it
arrives disabled. Use the Plugins page to toggle **Include dot files and folders**
and **Respect .gitignore**; both apply live without restarting the Host.

Requires DSH `>=0.2.2-rc.5 <0.3.0-0` (the patch targets that release's
`file-reference-local` row layout) and the web platform.

## Behavior

| Query kind | Source | Ranking |
| --- | --- | --- |
| bare `@query` | ripgrep enumeration (`--files`, `--hidden`, `--no-ignore`, `--glob=!...`) plus inferred ancestor directories | shipped `rankCandidates` |
| `@` (empty) and `@a/b/` (directory-scoped) | `ctx.workspaceFiles.list` for live directory state | shipped `rankCandidates` |

One bounded enumeration is cached per agent; `tool/result` events mark it stale,
just like the shipped provider's index. The first bare query of a session pays
the enumeration cost (~0.5 s on a 5k-file workspace); later keystrokes score the
cached set in tens of milliseconds.

## Configuration

Open **Plugins → Better @ file completion → Configure**, or edit the row's
`config` in the profile patch:

| Field | Default | Meaning |
| --- | --- | --- |
| `includeHiddenPaths` | `true` | Pass `--hidden` to ripgrep |
| `respectGitignore` | `true` | Apply `.gitignore`, `.ignore`, `.git/info/exclude`, global excludes |
| `maxResults` | `40` | Ranked candidates per query |
| `maxEntries` | `50000` | Cap on enumerated paths and inferred directories |
| `excludedPaths` | shipped defaults | Literal names or root-relative paths passed as `--glob=!...` |

Turning `respectGitignore` off puts ignored paths (including local untracked
artifacts) back into the candidate set. Turning `includeHiddenPaths` off restores
the shipped "hide dot segments" behavior while keeping the same ranking.

In a workspace that is not a Git repository and has no `.gitignore`, rg still
respects an `.ignore` or `.rgignore` file. Adding one is the way to exclude
scratch trees such as `temp_refs/` without changing plugin configuration.

## Verification

Developed and checked against DSH `0.2.2-rc.5` in an isolated profile:

- 19-query differential test against the shipped provider: empty / directory /
  drill / exclusion queries identical; subsequence queries such as `@vsl` and
  path-includes queries such as `@.agent` keep working; `visual` results are a
  superset of the shipped ones with no losses;
- a 41k-file non-Git workspace: `@agents.md` lists the root file first and then
  other directories' `AGENTS.md` files;
- gitignore enforcement checked with ignored `Derived/` and `Temp/` roots: no
  ignored paths leak while the switch is on;
- both settings switches verified live through `settings/mutate` and through
  the Plugins UI, with a cold enumeration cache on each switch change.

## Known limitations

- The Host's `subprocess` provider and packaged ripgrep are required. If either
  is missing, the service logs a warning and returns no candidates (the client
  shows an empty menu); the shipped in-memory index had no such dependency.
- Shipped packages (`@deepseek-ai/schemastery`, `@deepseek-ai/dsh-util-ripgrep`)
  are loaded from an installation anchor: `$DSH_INSTALL_DIR` when present,
  otherwise `process.argv[1]` (the dsh CLI entry). `$DSH_INSTALL_DIR` is set for
  the Harness's child processes but not always for the process that booted a web
  profile, so both are tried.
- The first bare query of a session pays the ripgrep enumeration cost; cached
  keystrokes are much cheaper. `maxEntries` bounds the enumerated set.

## License

MIT
