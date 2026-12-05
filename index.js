/**
 * Host `ctx.fileReferences` provider for `@file` completion.
 *
 * Bare queries: packaged ripgrep enumerates the workspace under the hidden /
 * gitignore / exclusion switches, then an fzf-v2 (Smith-Waterman, affine gaps)
 * scorer ranks the whole path set. Empty and directory-scoped queries use
 * `workspaceFiles.list` for live directory state. Selected values stay ordinary
 * prompt text: the index carries paths only.
 */
import { createRequire } from 'node:module'
import { resolve as resolvePath } from 'node:path'
import { pathToFileURL } from 'node:url'

// Out-of-tree bundles do not get a profile node_modules for shipped packages.
// $DSH_INSTALL_DIR is set for the Harness's child processes but not necessarily
// for the process that booted the web profile, so try every launcher anchor.
const anchors = [
  ...process.env.DSH_INSTALL_DIR ? [`${process.env.DSH_INSTALL_DIR}/package.json`] : [],
  ...process.argv[1] ? [resolvePath(process.argv[1])] : [],
]
let installRequire
for (const anchor of anchors) {
  try {
    const candidate = createRequire(anchor)
    candidate.resolve('@deepseek-ai/schemastery')
    candidate.resolve('@deepseek-ai/dsh-util-ripgrep')
    installRequire = candidate
    break
  } catch { /* next anchor */ }
}
if (installRequire === undefined) {
  throw new Error('better-at: cannot resolve the DSH installation from $DSH_INSTALL_DIR or process.argv[1]')
}
const z = installRequire('@deepseek-ai/schemastery')
const ripgrep = await import(pathToFileURL(installRequire.resolve('@deepseek-ai/dsh-util-ripgrep')).href)

const FILE_REFERENCE_PROMPT = 'Tokens prefixed with @ are paths the user explicitly referenced. Relative paths resolve from the workspace root; absolute paths identify files or directories on the host. A trailing slash marks a directory: list it when its contents matter. Anything else is a file: use the read tool when its contents are needed, and do not claim to have inspected it before reading. @"..." quotes a path containing spaces.'

const VCS_NAMES = ['.git', '.svn', '.hg', '.bzr', '.jj', '.sl']
const DEFAULT_EXCLUDED_PATHS = [
  '.git', 'node_modules', 'dist', 'build', 'out', 'coverage', 'target',
  '.next', '.nuxt', '.turbo', '.venv', '__pycache__', '.pytest_cache',
  '.mypy_cache', '.gradle',
]

/** Volatile fields are live: the settings page can switch them without a remount. */
export const Config = z.object({
  maxResults: z.number().step(1).min(1).default(40),
  maxEntries: z.number().step(1).min(1).default(50000),
  includeHiddenPaths: z.boolean().default(true).volatile(),
  respectGitignore: z.boolean().default(true).volatile(),
  excludedPaths: z.array(z.string()).default([...DEFAULT_EXCLUDED_PATHS]),
})

export const inject = ['agents', 'workingDirectory', 'workspaceFiles', 'fs', 'subprocess']

export function apply(ctx, rawConfig = {}) {
  const config = normalize(rawConfig)
  const files = ctx.workspaceFiles
  const workingDirectory = ctx.workingDirectory
  const excluded = new Set(config.excludedPaths.map(path => path.replace(/\/+$/, '')))
  // One bounded enumeration per agent; the first bare query pays for ripgrep,
  // later keystrokes score the cached path set. Tool results mark it stale.
  const caches = new Map()

  const enumerateFor = async (agent, cwd, options, signal) => {
    const key = JSON.stringify([cwd, options.includeHidden, options.respectGitignore, options.excludedPaths, options.maxEntries])
    const cached = caches.get(agent)
    if (cached && cached.key === key && !cached.stale) return cached.entries
    const entries = await enumerate(ctx, cwd, options, signal)
    signal.throwIfAborted()
    caches.set(agent, { key, entries, stale: false })
    return entries
  }
  ctx.on('session/event', (_session, event) => {
    if (event.type !== 'tool/result') return
    for (const cached of caches.values()) cached.stale = true
  })
  ctx.effect(() => () => { caches.clear() }, 'better-at: enumeration cache')

  const list = async (agent, rawQuery, signal) => {
    const cwd = await workingDirectory.ensure(agent, signal)
    const scope = { sessionId: agent.id, workspaceRoot: cwd }
    const query = rawQuery.replaceAll('\\', '/')
    const slash = query.lastIndexOf('/')
    if (query === '' || slash >= 0) {
      const directory = slash < 0 ? '' : query.slice(0, slash + 1)
      const fragment = slash < 0 ? '' : query.slice(slash + 1)
      return await listDirectory(files, scope, directory, fragment, excluded, config.maxResults, signal)
    }
    let entries
    try {
      entries = await enumerateFor(agent, cwd, {
        excludedPaths: config.excludedPaths,
        includeHidden: flag(config.includeHiddenPaths, true),
        respectGitignore: flag(config.respectGitignore, true),
        maxEntries: config.maxEntries,
      }, signal)
    } catch (error) {
      // The client folds a failed Remote into an empty menu; keep Host-side evidence.
      ctx.logger.warn(`better-at: workspace enumeration failed: ${String(error)}`)
      return []
    }
    signal.throwIfAborted()
    return rankFuzzy(entries, query, config.maxResults)
  }

  ctx.provide('fileReferences', { list })

  const fibers = new Map()
  const install = (agent) => {
    if (fibers.has(agent)) return
    const fiber = agent.ctx.inject(['systemPrompt', 'tools'], (scope) => {
      scope.systemPrompt.section({
        name: 'context:file-reference',
        order: scope.systemPrompt.getSectionOrder('FILE_REFERENCE'),
        text: () => scope.tools.get('read', agent) === undefined ? '' : FILE_REFERENCE_PROMPT,
      })
    })
    fibers.set(agent, fiber)
  }
  for (const agent of ctx.agents.list()) install(agent)
  ctx.on('agent/created', async ({ agent }) => { install(agent) })
  ctx.on('agent/disposed', ({ agent }) => {
    caches.delete(agent)
    const fiber = fibers.get(agent)
    if (fiber === undefined) return
    fibers.delete(agent)
    void fiber.dispose().catch(error => ctx.logger.warn(`better-at: prompt cleanup failed: ${String(error)}`))
  })
  ctx.effect(() => () => {
    for (const fiber of fibers.values()) void fiber.dispose().catch(() => {})
    fibers.clear()
  }, 'better-at: prompt fibers')
}

/** Read a volatile config reference at call time, or an ordinary resolved value. */
function flag(value, fallback) {
  if (value && typeof value === 'object' && typeof value.get === 'function') {
    const current = value.get()
    return current === undefined ? fallback : current
  }
  return value === undefined ? fallback : value
}

function normalize(raw) {
  return {
    maxResults: Number.isSafeInteger(raw.maxResults) && raw.maxResults > 0 ? raw.maxResults : 40,
    maxEntries: Number.isSafeInteger(raw.maxEntries) && raw.maxEntries > 0 ? raw.maxEntries : 50000,
    includeHiddenPaths: raw.includeHiddenPaths,
    respectGitignore: raw.respectGitignore,
    excludedPaths: Array.isArray(raw.excludedPaths)
      ? raw.excludedPaths.filter(path => typeof path === 'string' && path.length > 0)
      : [...DEFAULT_EXCLUDED_PATHS],
  }
}

function escapeGlob(path) {
  return path.replace(/[\\*?[\]{}!]/g, '\\$&')
}

/** Enumerate every filtered path and its inferred ancestor directories. */
async function enumerate(ctx, cwd, options, signal) {
  const root = await ctx.fs.resolve(cwd, { signal })
  const processCwd = ctx.fs.processPath(root)
  const argv = ['--files', '--sort=path', '--null', '--path-separator=/']
  if (options.includeHidden) argv.push('--hidden')
  if (!options.respectGitignore) argv.push('--no-ignore')
  for (const name of VCS_NAMES) argv.push(`--glob=!${escapeGlob(name)}`)
  for (const path of options.excludedPaths) {
    argv.push(`--glob=!${path.includes('/') ? '/' : ''}${escapeGlob(path)}`)
  }
  const handle = await ripgrep.spawnRipgrep(ctx.subprocess, {
    argv,
    cwd: processCwd,
    stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: 65536 } },
    graceMs: 3000,
    signal,
  })
  const entries = new Map()
  const run = await ripgrep.readRipgrepLines(handle, '\0', path => {
    if (!path) return true
    if (entries.size >= options.maxEntries) return false
    entries.set(path, { path, kind: 'file' })
    let end = path.lastIndexOf('/')
    while (end !== -1) {
      const dir = path.slice(0, end)
      if (!entries.has(dir)) entries.set(dir, { path: dir, kind: 'directory' })
      end = path.lastIndexOf('/', end - 1)
    }
    return true
  })
  if (!run.stopped && (run.outcome.signal !== null
    || (run.outcome.exitCode !== 0 && run.outcome.exitCode !== 1 && run.outcome.exitCode !== 2))) {
    throw new Error(`ripgrep exited with code ${run.outcome.exitCode} and signal ${run.outcome.signal}`)
  }
  return [...entries.values()]
}

// fzf FuzzyMatchV2 / nucleo scoring constants, path scheme.
const SCORE_MATCH = 16
const GAP_START = -3
const GAP_EXTENSION = -1
const BONUS_BOUNDARY = 8
const BONUS_BOUNDARY_WHITE = 8
const BONUS_BOUNDARY_DELIMITER = 9
const BONUS_NON_WORD = 8
const BONUS_CAMEL = 7
const BONUS_CONSECUTIVE = 4
const FIRST_CHAR_MULTIPLIER = 2

const WHITE = 0, NON_WORD = 1, DELIMITER = 2, LOWER = 3, UPPER = 4, LETTER = 5, NUMBER = 6

function charClass(ch) {
  const code = ch.codePointAt(0)
  if (code >= 97 && code <= 122) return LOWER
  if (code >= 65 && code <= 90) return UPPER
  if (code >= 48 && code <= 57) return NUMBER
  if ('/:,;|'.includes(ch)) return DELIMITER
  if (ch === ' ' || ch === '\t' || ch === '\n') return WHITE
  if (/\p{L}/u.test(ch)) return LETTER
  return NON_WORD
}

function bonusFor(prev, current) {
  if (current >= NON_WORD) {
    if (prev === WHITE) return BONUS_BOUNDARY_WHITE
    if (prev === DELIMITER) return BONUS_BOUNDARY_DELIMITER
    if (prev === NON_WORD) return BONUS_BOUNDARY
  }
  if ((prev === LOWER && current === UPPER) || (prev !== NUMBER && current === NUMBER)) return BONUS_CAMEL
  if (current === NON_WORD || current === DELIMITER) return BONUS_NON_WORD
  if (current === WHITE) return BONUS_BOUNDARY_WHITE
  return 0
}

/**
 * Modified Smith-Waterman score of one path against the pattern, or undefined
 * when the pattern is not a subsequence. Local alignment with affine gaps,
 * boundary / camelCase / consecutive bonuses and a first-character multiplier.
 */
function fuzzyScore(text, pattern) {
  const m = pattern.length, n = text.length
  if (m === 0) return 0
  if (m > n || m > 64) return undefined
  const lower = text.toLowerCase()
  let cursor = 0
  for (const ch of pattern) {
    cursor = lower.indexOf(ch, cursor)
    if (cursor < 0) return undefined
    cursor += 1
  }
  const bonus = new Int16Array(n)
  let prev = DELIMITER
  for (let j = 0; j < n; j += 1) {
    const current = charClass(text[j])
    bonus[j] = j === 0 ? BONUS_BOUNDARY_WHITE : bonusFor(prev, current)
    prev = current
  }
  let H = new Int16Array(n), C = new Int16Array(n)
  let inGap = false
  for (let j = 0; j < n; j += 1) {
    if (lower[j] === pattern[0]) {
      H[j] = SCORE_MATCH + bonus[j] * FIRST_CHAR_MULTIPLIER
      C[j] = 1
      inGap = false
    } else {
      H[j] = Math.max((j > 0 ? H[j - 1] : 0) + (inGap ? GAP_EXTENSION : GAP_START), 0)
      C[j] = 0
      inGap = true
    }
  }
  for (let i = 1; i < m; i += 1) {
    const nextH = new Int16Array(n), nextC = new Int16Array(n)
    inGap = false
    for (let j = 0; j < n; j += 1) {
      const left = j > 0 ? nextH[j - 1] : 0
      const s2 = left + (inGap ? GAP_EXTENSION : GAP_START)
      let s1 = -Infinity, consecutive = 0
      if (lower[j] === pattern[i]) {
        s1 = (j > 0 ? H[j - 1] : 0) + SCORE_MATCH
        const b0 = bonus[j]
        let b = b0
        consecutive = (j > 0 ? C[j - 1] : 0) + 1
        if (consecutive > 1) {
          const firstBonus = bonus[j - consecutive + 1] ?? 0
          if (b >= BONUS_BOUNDARY && b > firstBonus) consecutive = 1
          else b = Math.max(b, BONUS_CONSECUTIVE, firstBonus)
        }
        if (s1 + b < s2) { s1 += b0; consecutive = 0 }
        else s1 += b
      }
      nextC[j] = consecutive
      inGap = s1 < s2
      nextH[j] = Math.max(s1, s2, 0)
    }
    H = nextH
    C = nextC
  }
  let best = 0
  for (let j = 0; j < n; j += 1) if (H[j] > best) best = H[j]
  return best > 0 ? best : undefined
}

/** Directory-scoped queries keep the shipped provider's deterministic ranking. */
function rank(candidates, query, limit) {
  const ranked = []
  for (const candidate of candidates) {
    const score = subsequenceRank(candidate, query)
    if (score !== undefined) ranked.push({ candidate, score })
  }
  ranked.sort((left, right) =>
    right.score - left.score
    || kindRank(left.candidate.kind) - kindRank(right.candidate.kind)
    || (query === '' ? 0 : left.candidate.path.length - right.candidate.path.length)
    || compareText(left.candidate.path, right.candidate.path))
  return ranked.slice(0, limit).map(entry => entry.candidate)
}

function subsequenceRank(candidate, query) {
  if (query === '') return 0
  const path = candidate.path.toLowerCase()
  const name = path.slice(path.lastIndexOf('/') + 1)
  const needle = query.toLowerCase()
  const directoryBonus = candidate.kind === 'directory' ? 25 : 0
  if (name === needle) return 1000 + directoryBonus
  if (name.startsWith(needle)) return 900 + directoryBonus
  if (name.includes(needle)) return 700 + directoryBonus
  if (path.includes(needle)) return 500 + directoryBonus
  let targetIndex = 0, gap = 0
  for (const character of needle) {
    const found = path.indexOf(character, targetIndex)
    if (found < 0) return undefined
    gap += found - targetIndex
    targetIndex = found + 1
  }
  return 300 + Math.max(0, 100 - gap) + directoryBonus
}

/** Rank the full enumerated set by fuzzy alignment, then path-shape tiebreaks. */
function rankFuzzy(candidates, query, limit) {
  const needle = query.toLowerCase()
  const ranked = []
  for (const candidate of candidates) {
    const base = fuzzyScore(candidate.path, needle)
    if (base === undefined) continue
    const name = candidate.path.slice(candidate.path.lastIndexOf('/') + 1).toLowerCase()
    let score = base
    if (name === needle) score += 80
    else if (name.startsWith(needle)) score += 40
    if (candidate.kind === 'directory') score += 12
    score -= candidate.path.split('/').length
    ranked.push({ candidate, score })
  }
  ranked.sort((left, right) =>
    right.score - left.score
    || kindRank(left.candidate.kind) - kindRank(right.candidate.kind)
    || left.candidate.path.length - right.candidate.path.length
    || compareText(left.candidate.path, right.candidate.path))
  return ranked.slice(0, limit).map(entry => entry.candidate)
}

function kindRank(kind) {
  return kind === 'directory' ? 0 : 1
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0
}

/** List one live directory, keeping the shipped provider's hidden-entry and exclusion rules. */
async function listDirectory(files, scope, displayDirectory, fragment, excluded, maxResults, signal) {
  if (displayDirectory.split('/').some(segment => excluded.has(segment))) return []
  let listing
  try {
    listing = await files.list(scope, displayDirectory === '' ? '.' : displayDirectory, signal)
  } catch {
    return []
  }
  signal.throwIfAborted()
  const candidates = []
  for (const entry of listing.entries) {
    if (entry.name.startsWith('.') && !fragment.startsWith('.')) continue
    if (entry.type === 'directory') {
      if (excluded.has(entry.name)) continue
      candidates.push({ path: `${displayDirectory}${entry.name}`, kind: 'directory' })
    } else if (entry.type === 'file') {
      candidates.push({ path: `${displayDirectory}${entry.name}`, kind: 'file' })
    }
  }
  return rank(candidates, fragment, maxResults)
}
