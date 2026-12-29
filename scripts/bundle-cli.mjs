#!/usr/bin/env node
/**
 * Bundles cli/src/*.mjs into cli/orca-skill.mjs and plugin/cli/orca-skill.mjs.
 *
 * Why:
 * - Server/local installers only copy the single file `cli/orca-skill.mjs`.
 * - An Orca catalog install only ships `plugin/`, so `plugin/cli/orca-skill.mjs`
 *   carries an identical copy (loaded in-process on Windows by `plugin/src/localCli.ts`).
 * - Zero third-party dependencies: only Node.js built-ins.
 *
 * Edit the ES modules under `cli/src/`, then run this script.
 *
 * Usage: node scripts/bundle-cli.mjs [--check]
 *   --check  rebuild in memory and compare against both outputs; exit 1 on mismatch.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const defaultSrcDir = path.join(repoRoot, 'cli', 'src')
const cliTarget = path.join(repoRoot, 'cli', 'orca-skill.mjs')
const pluginTarget = path.join(repoRoot, 'plugin', 'cli', 'orca-skill.mjs')

/**
 * Explicit bundle order: foundational constants/utils first, main entrypoint last.
 * Every `.mjs` file under `cli/src/` must appear here exactly once.
 */
export const SOURCE_FILES = [
  // 基础层
  'constants.mjs',
  'fs-utils.mjs',
  'lock.mjs',
  'frontmatter.mjs',
  // 存储层
  'library.mjs',
  'record.mjs',
  'registry.mjs',
  'mirror.mjs',
  'modified.mjs',
  'links.mjs',
  'global-sync.mjs',
  'git-exclude.mjs',
  // 命令层
  'commands/local.mjs',
  'commands/list.mjs',
  'commands/enable.mjs',
  'commands/import.mjs',
  'commands/install.mjs',
  'commands/doctor.mjs',
  'commands/global.mjs',
  'commands/tags.mjs',
  'commands/remove.mjs',
  'commands/trash.mjs',
  'commands/resync.mjs',
  // 入口层
  'args.mjs',
  'output.mjs',
  'main.mjs',
]

/**
 * Public API exported by the generated single-file `cli/orca-skill.mjs`.
 * Internal `export` keywords used only between `cli/src/` modules are stripped
 * when bundling so the public export surface stays exact.
 */
export const PUBLIC_EXPORTS = new Set([
  'AGENTS',
  'ALL_AGENT_IDS',
  'CLI_VERSION',
  'DOWNLOADS_DIRNAME',
  'DOWNLOAD_TTL_MS',
  'EXIT_CODES',
  'GIT_EXCLUDE_BEGIN',
  'GIT_EXCLUDE_END',
  'GLOBAL_TARGETS',
  'IMPORT_MAX_BYTES',
  // scripts/sync-*.mjs take the same lock while they merge a library.
  'LOCK_TOKEN_ENV',
  'IMPORT_MAX_FILES',
  'MAX_TAGS_PER_SKILL',
  'MAX_TAG_LENGTH',
  'META_FILENAME',
  'META_VERSION',
  'MIRROR_MARKER_FILENAME',
  'MIRROR_MARKER_VERSION',
  'RECORD_FILENAME',
  'RECORD_VERSION',
  'SKILL_FILENAME',
  'TARGETS',
  'TRASH_DIRNAME',
  'TRASH_META_DIRNAME',
  'TRASH_META_VERSION',
  'WORKSPACES_FILENAME',
  'WORKSPACES_VERSION',
  'acquireLibraryLock',
  'canonicalPath',
  'dirsForAgents',
  'encodeFramedOutput',
  'heldLockToken',
  'isPathInside',
  'isValidSkillName',
  'normalizeAgents',
  'normalizePathForCompare',
  'parseGithubUrl',
  'parseSkillFrontmatter',
  'pathsEqual',
  'releaseLibraryLock',
  'runCli',
  'runCliCaptured',
  'validateAndNormalizeTags',
  'withCanonicalCache',
])

const GENERATED_HEADER = [
  '#!/usr/bin/env node',
  '// GENERATED FILE — DO NOT EDIT DIRECTLY.',
  '// Built from cli/src/ by `node scripts/bundle-cli.mjs`.',
].join('\n')

// Compare with line endings normalised: a Windows checkout may turn files into CRLF.
const normalise = (text) => text.replace(/\r\n/g, '\n')

function listMjsFiles(dir, prefix = '') {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      results.push(...listMjsFiles(path.join(dir, entry.name), rel))
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      results.push(rel)
    }
  }
  return results.sort()
}

function recordNodeImport(nodeImports, specifier, clause, fileLabel) {
  let entry = nodeImports.get(specifier)
  if (!entry) {
    entry = { defaultName: null, namespaceName: null, named: new Set() }
    nodeImports.set(specifier, entry)
  }

  const trimmed = clause.trim()
  const nsMatch = trimmed.match(/^\*\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*)$/)
  if (nsMatch) {
    if (entry.namespaceName && entry.namespaceName !== nsMatch[1]) {
      throw new Error(`${fileLabel}: conflicting namespace import for "${specifier}" (${entry.namespaceName} vs ${nsMatch[1]})`)
    }
    entry.namespaceName = nsMatch[1]
    return
  }

  let rest = trimmed
  if (!rest.startsWith('{')) {
    const commaIdx = rest.indexOf(',')
    const defName = (commaIdx === -1 ? rest : rest.slice(0, commaIdx)).trim()
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(defName)) {
      throw new Error(`${fileLabel}: unsupported import clause "${clause}" for "${specifier}"`)
    }
    if (entry.defaultName && entry.defaultName !== defName) {
      throw new Error(`${fileLabel}: conflicting default import for "${specifier}" (${entry.defaultName} vs ${defName})`)
    }
    entry.defaultName = defName
    rest = commaIdx === -1 ? '' : rest.slice(commaIdx + 1).trim()
  }

  if (rest) {
    const namedMatch = rest.match(/^\{([\s\S]*)\}$/)
    if (!namedMatch) {
      throw new Error(`${fileLabel}: unsupported named import clause "${clause}" for "${specifier}"`)
    }
    for (const rawItem of namedMatch[1].split(',')) {
      const item = rawItem.trim().replace(/\s+/g, ' ')
      if (item) entry.named.add(item)
    }
  }
}

function formatNodeImports(nodeImports) {
  const lines = []
  for (const [specifier, entry] of nodeImports.entries()) {
    const parts = []
    if (entry.defaultName) parts.push(entry.defaultName)
    if (entry.namespaceName) parts.push(`* as ${entry.namespaceName}`)
    if (entry.named.size > 0) parts.push(`{ ${Array.from(entry.named).join(', ')} }`)
    lines.push(`import ${parts.join(', ')} from '${specifier}';`)
  }
  return lines
}

function processSourceFile(rawText, fileLabel, { isFirst, nodeImports, emittedExports }) {
  const lines = normalise(rawText).split('\n')
  let idx = 0

  if (lines[0] && lines[0].startsWith('#!')) {
    idx = 1
  }

  // If the first file starts with a JSDoc banner before imports, preserve it above hoisted imports.
  let leadingDocblock = null
  if (isFirst && lines[idx] && lines[idx].startsWith('/**')) {
    const start = idx
    while (idx < lines.length && !lines[idx].includes('*/')) {
      idx += 1
    }
    if (idx < lines.length) {
      idx += 1
      leadingDocblock = lines.slice(start, idx).join('\n')
    }
  }

  const outLines = []
  let inLeadingImports = true

  while (idx < lines.length) {
    const line = lines[idx]

    // Handle top-level static `import ... from '...';` statements
    if (/^import\s/.test(line)) {
      let stmt = line
      while (!/from\s+['"][^'"]+['"]\s*;?\s*$/.test(stmt)) {
        idx += 1
        if (idx >= lines.length) {
          throw new Error(`${fileLabel}: unterminated import statement starting with: ${line}`)
        }
        stmt += '\n' + lines[idx]
      }
      const m = stmt.match(/^import\s+([\s\S]+?)\s+from\s+['"]([^'"]+)['"]\s*;?\s*$/)
      if (!m) {
        throw new Error(`${fileLabel}: unsupported import statement: ${stmt}`)
      }
      const [, clause, specifier] = m
      if (specifier.startsWith('node:')) {
        recordNodeImport(nodeImports, specifier, clause, fileLabel)
      } else if (specifier.startsWith('./') || specifier.startsWith('../')) {
        // Relative sibling import: dropped because all modules are concatenated into one scope.
      } else {
        throw new Error(`${fileLabel}: external import "${specifier}" is not allowed (zero-dependency CLI)`)
      }
      idx += 1
      continue
    }

    // Skip blank lines before actual module body begins (between removed imports and first code/comment)
    if (inLeadingImports && line.trim() === '') {
      idx += 1
      continue
    }
    inLeadingImports = false

    // Handle top-level `export { ... };`
    if (/^export\s*\{/.test(line)) {
      let stmt = line
      while (!/\}\s*(?:from\s+['"][^'"]+['"])?\s*;?\s*$/.test(stmt)) {
        idx += 1
        if (idx >= lines.length) {
          throw new Error(`${fileLabel}: unterminated export list starting with: ${line}`)
        }
        stmt += '\n' + lines[idx]
      }
      if (/\}\s*from\s+['"]/.test(stmt)) {
        throw new Error(`${fileLabel}: re-export statement not supported in bundle: ${stmt}`)
      }
      const m = stmt.match(/^export\s*\{([\s\S]*)\}\s*;?\s*$/)
      const kept = []
      for (const rawItem of m[1].split(',')) {
        const item = rawItem.trim().replace(/\s+/g, ' ')
        if (!item) continue
        const aliasMatch = item.match(/^([A-Za-z_$][A-Za-z0-9_$]*)(?:\s+as\s+([A-Za-z_$][A-Za-z0-9_$]*))?$/)
        if (!aliasMatch) {
          throw new Error(`${fileLabel}: unsupported export item "${item}"`)
        }
        const exportedName = aliasMatch[2] || aliasMatch[1]
        if (PUBLIC_EXPORTS.has(exportedName)) {
          kept.push(item)
          emittedExports.add(exportedName)
        }
      }
      if (kept.length > 0) {
        outLines.push(`export { ${kept.join(', ')} };`)
      }
      idx += 1
      continue
    }

    if (/^export\s+default\b/.test(line)) {
      throw new Error(`${fileLabel}: default exports are not supported in bundle`)
    }

    // Handle top-level inline `export const/let/var/function/async function/class <name>`
    const inlineExport = line.match(/^export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/)
    if (inlineExport) {
      const name = inlineExport[1]
      if (PUBLIC_EXPORTS.has(name)) {
        emittedExports.add(name)
        outLines.push(line)
      } else {
        outLines.push(line.replace(/^export\s+/, ''))
      }
      idx += 1
      continue
    }

    if (/^export\b/.test(line)) {
      throw new Error(`${fileLabel}: unsupported export statement: ${line}`)
    }

    outLines.push(line)
    idx += 1
  }

  // Trim trailing blank lines from this module's body
  while (outLines.length > 0 && outLines[outLines.length - 1].trim() === '') {
    outLines.pop()
  }

  return {
    leadingDocblock,
    body: outLines.join('\n'),
  }
}

export function bundleCli({ srcDir = defaultSrcDir, files = SOURCE_FILES, verifyAllFilesListed = true } = {}) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`CLI source directory not found: ${srcDir}`)
  }

  if (verifyAllFilesListed) {
    const listed = new Set(files)
    if (listed.size !== files.length) {
      throw new Error('Duplicate entries in SOURCE_FILES')
    }
    const onDisk = listMjsFiles(srcDir)
    const unlisted = onDisk.filter((f) => !listed.has(f))
    if (unlisted.length > 0) {
      throw new Error(`Unlisted .mjs files in ${srcDir}: ${unlisted.join(', ')}`)
    }
    const missing = files.filter((f) => !fs.existsSync(path.join(srcDir, f)))
    if (missing.length > 0) {
      throw new Error(`Missing .mjs files listed in SOURCE_FILES: ${missing.join(', ')}`)
    }
  }

  const nodeImports = new Map()
  const emittedExports = new Set()
  const bodies = []
  let firstDocblock = null

  for (let i = 0; i < files.length; i += 1) {
    const rel = files[i]
    const fullPath = path.join(srcDir, rel)
    const raw = fs.readFileSync(fullPath, 'utf8')
    const res = processSourceFile(raw, rel, {
      isFirst: i === 0,
      nodeImports,
      emittedExports,
    })
    if (i === 0 && res.leadingDocblock) {
      firstDocblock = res.leadingDocblock
    }
    if (res.body.length > 0) {
      bodies.push(res.body)
    }
  }

  // Ensure every expected public export was emitted
  const missingExports = [...PUBLIC_EXPORTS].filter((name) => !emittedExports.has(name)).sort()
  if (missingExports.length > 0) {
    throw new Error(`Bundle is missing public exports: ${missingExports.join(', ')}`)
  }

  const sections = []
  sections.push(firstDocblock ? `${GENERATED_HEADER}\n${firstDocblock}` : GENERATED_HEADER)

  const importLines = formatNodeImports(nodeImports)
  if (importLines.length > 0) {
    sections.push(importLines.join('\n'))
  }

  sections.push(bodies.join('\n\n'))

  return withManifestVersion(sections.join('\n\n') + '\n')
}

/** The one place the version number is written is the plugin manifest; the CLI takes it from there. */
function withManifestVersion(text) {
  const line = /^export const CLI_VERSION = '[^']*';$/m
  if (!line.test(text)) return text
  const { version } = JSON.parse(fs.readFileSync(path.join(repoRoot, 'plugin', 'orca-plugin.json'), 'utf8'))
  return text.replace(line, `export const CLI_VERSION = '${version}';`)
}

function main() {
  const wanted = bundleCli()
  const targets = [
    { label: 'cli/orca-skill.mjs', filePath: cliTarget, executable: true },
    { label: 'plugin/cli/orca-skill.mjs', filePath: pluginTarget, executable: false },
  ]

  if (process.argv.includes('--check')) {
    const stale = []
    for (const t of targets) {
      const current = fs.existsSync(t.filePath) ? normalise(fs.readFileSync(t.filePath, 'utf8')) : null
      if (current !== wanted) stale.push(t.label)
    }
    if (stale.length === 0) {
      console.log('cli/orca-skill.mjs and plugin/cli/orca-skill.mjs are up to date.')
      process.exit(0)
    }
    console.error(`Out of date: ${stale.join(', ')}. Run \`node scripts/bundle-cli.mjs\`.`)
    process.exit(1)
  }

  let updated = 0
  for (const t of targets) {
    const current = fs.existsSync(t.filePath) ? normalise(fs.readFileSync(t.filePath, 'utf8')) : null
    if (current === wanted) {
      console.log(`${t.label} is already up to date.`)
    } else {
      fs.mkdirSync(path.dirname(t.filePath), { recursive: true })
      fs.writeFileSync(t.filePath, wanted)
      if (t.executable && process.platform !== 'win32') {
        fs.chmodSync(t.filePath, 0o755)
      }
      console.log(`Generated ${t.label}.`)
      updated += 1
    }
  }
  if (updated === 0) {
    console.log('All CLI bundles are up to date.')
  }
}

const isMain = (() => {
  if (!process.argv[1]) return false
  try {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
})()

if (isMain) {
  main()
}
