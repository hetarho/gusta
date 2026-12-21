import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { AGENT_CONFIG, LOCK_FILE, PACKAGE_NAME, skillRoots } from './constants.mjs'
import { SkillPackageError } from './errors.mjs'
import { nativeSkillFiles } from './native.mjs'
import { getPackageInfo } from './package-info.mjs'
import { bundledSkillsRoot, discoverSkills } from './skill-set.mjs'
import { readInOrder } from './read-in-order.mjs'

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function toNativePath(portablePath) {
  return portablePath.split('/').join(path.sep)
}

function normalizeAgents(agents, files) {
  // Codex discovers both .codex/skills and .agents/skills. Pick one physical
  // layout so adding a shared client doesn't list every command twice.
  const installed = agentsForFiles(files)
  const selected = new Set(agents ?? (installed.length ? installed : ['claude', 'shared']))
  if (selected.has('codex') && (selected.has('shared') || installed.includes('shared'))) {
    selected.delete('codex')
    selected.add('shared')
  }
  const uniqueAgents = [...selected]
  if (uniqueAgents.length === 0) {
    throw new SkillPackageError('설치하거나 검사할 에이전트를 하나 이상 선택해야 합니다.')
  }
  const invalid = uniqueAgents.filter((agent) => !Object.hasOwn(AGENT_CONFIG, agent))
  if (invalid.length > 0) {
    throw new SkillPackageError(`지원하지 않는 에이전트입니다: ${invalid.join(', ')}`)
  }
  return uniqueAgents.sort()
}

// Switching to shared replaces only lock-owned Codex files, after the same
// conflict checks as an ordinary update. Untracked files never enter the plan.
function managedRoots(agents) {
  return skillRoots(agents.includes('shared') ? [...agents, 'codex'] : agents)
}

function selectedRoot(relativePath, roots) {
  return roots.find((root) => relativePath.startsWith(`${root}/`))
}

function agentsForFiles(files) {
  const paths = Object.keys(files)
  return Object.keys(AGENT_CONFIG).filter((agent) => {
    const roots = skillRoots([agent])
    return paths.some((file) => selectedRoot(file, roots))
  }).sort()
}

export function isSafeLockPath(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.includes('\\')) return false
  if (path.posix.isAbsolute(relativePath) || path.posix.normalize(relativePath) !== relativePath) {
    return false
  }

  const root = selectedRoot(relativePath, skillRoots())
  if (!root) return false

  const remainder = relativePath.slice(root.length + 1)
  const segments = remainder.split('/')
  return segments.length >= 2 && segments.every((segment) => segment && segment !== '.' && segment !== '..')
}

async function assertSafeTargetRoot(targetRoot) {
  try {
    const stats = await lstat(targetRoot)
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      throw new SkillPackageError(`대상 경로는 실제 디렉터리여야 합니다: ${targetRoot}`)
    }
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

async function assertSafeDestinationParents(targetRoot, relativePath) {
  let current = targetRoot
  const segments = relativePath.split('/')

  for (const segment of segments.slice(0, -1)) {
    current = path.join(current, segment)
    try {
      const stats = await lstat(current)
      if (stats.isSymbolicLink()) {
        throw new SkillPackageError(`대상 경로에 심볼릭 링크가 포함되어 있습니다: ${relativePath}`)
      }
      if (!stats.isDirectory()) {
        throw new SkillPackageError(`대상 경로의 상위 항목이 디렉터리가 아닙니다: ${relativePath}`)
      }
    } catch (error) {
      if (error?.code === 'ENOENT') return
      throw error
    }
  }
}

export async function readLock(targetRoot) {
  const lockPath = path.join(targetRoot, LOCK_FILE)
  try {
    const stats = await lstat(lockPath)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new SkillPackageError(`${LOCK_FILE}은 실제 일반 파일이어야 합니다.`)
    }
    const lock = JSON.parse(await readFile(lockPath, 'utf8'))
    if (
      lock.schemaVersion !== 1 ||
      lock.packageName !== PACKAGE_NAME ||
      typeof lock.files !== 'object' ||
      lock.files === null ||
      Array.isArray(lock.files)
    ) {
      throw new SkillPackageError(`${LOCK_FILE} 형식이 올바르지 않습니다.`)
    }
    const invalidPaths = Object.keys(lock.files).filter((relativePath) => !isSafeLockPath(relativePath))
    const invalidRecords = Object.entries(lock.files).filter(
      ([, record]) =>
        typeof record !== 'object' ||
        record === null ||
        !/^[a-f0-9]{64}$/.test(record.sha256),
    )
    if (invalidPaths.length > 0 || invalidRecords.length > 0) {
      throw new SkillPackageError(`${LOCK_FILE}에 안전하지 않거나 잘못된 파일 기록이 있습니다.`, [
        ...invalidPaths,
        ...invalidRecords.map(([relativePath]) => relativePath),
      ])
    }
    return lock
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { schemaVersion: 1, packageName: PACKAGE_NAME, files: {} }
    }
    if (error instanceof SyntaxError) {
      throw new SkillPackageError(`${LOCK_FILE}의 JSON 형식이 올바르지 않습니다.`)
    }
    throw error
  }
}

async function readDestinationState(absolutePath) {
  try {
    const stats = await lstat(absolutePath)
    if (!stats.isFile()) return { type: stats.isSymbolicLink() ? 'symlink' : 'other' }
    const contents = await readFile(absolutePath)
    // Git can check out the same tracked UTF-8 text with CRLF. Keep the byte
    // hash for old locks and binary files, and compare LF text when applicable.
    const lfHash = contents.includes('\r\n') && !contents.includes(0) && isUtf8(contents)
      ? sha256(contents.toString().replaceAll('\r\n', '\n')) : null
    const hash = sha256(contents)
    return { type: 'file', matches: (expected) => hash === expected || (lfHash !== null && lfHash === expected) }
  } catch (error) {
    if (error?.code === 'ENOENT') return { type: 'missing' }
    throw error
  }
}

// Some clients enforce the open skill schema. Strip only host-specific YAML
// directives from shared copies. Discovery of private skills is path-based.
function portableSkill(contents) {
  const text = contents.toString('utf8')
  return Buffer.from(text.replace(/^---\r?\n[\s\S]*?\r?\n---(?=\r?\n|$)/, header =>
    header.replace(/^(?:argument-hint|user-invocable):[^\n]*\n/gm, '')))
}

async function createDesiredFiles({ skillsRoot, agents }) {
  const skills = await discoverSkills({ skillsRoot })
  const desired = new Map()
  const selected = skills.flatMap(skill => skill.files.filter(file =>
    agents.some(agent => AGENT_CONFIG[agent].include(file.relativePath))))
  const sources = new Map(await readInOrder(selected, async file => [file, await readFile(file.absolutePath)]))

  for (const agent of agents) {
    const { root: publicRoot, internalRoot = publicRoot, include } = AGENT_CONFIG[agent]
    for (const skill of skills) {
      const root = skill.metadata.userInvocable ? publicRoot : internalRoot
      for (const file of skill.files) {
        if (!include(file.relativePath)) continue
        const bytes = sources.get(file)
        const contents = agent === 'shared' && file.relativePath === 'SKILL.md' ? portableSkill(bytes) : bytes
        const relativePath = `${root}/${skill.name}/${file.relativePath}`
        desired.set(relativePath, {
          contents,
          executable: file.executable,
          hash: sha256(contents),
        })
      }
    }
  }

  return { desired, skills }
}

async function inspectDesired(targetRoot, desired, lock) {
  const names = [...desired.keys()]
  const copies = names.some(name => Object.hasOwn(lock.files, name)) ? await nativeSkillFiles(targetRoot, names) : null
  return readInOrder([...desired], async ([relativePath, source]) => {
    const destination = path.join(targetRoot, toNativePath(relativePath))
    const item = { relativePath, source, destination }
    // Only skip identical copies. Let the regular checks decide every
    // conflict or write, including CRLF normalization and non-files.
    if (copies?.get(relativePath)?.equals(source.contents)) return { ...item, unchanged: true }
    await assertSafeDestinationParents(targetRoot, relativePath)
    const current = await readDestinationState(destination)
    return { ...item, current, unchanged: current.type === 'file' && current.matches(source.hash) }
  })
}

async function pruneEmptyParents(startDirectory, stopDirectory) {
  let current = startDirectory
  while (current.startsWith(`${stopDirectory}${path.sep}`) && current !== stopDirectory) {
    const entries = await readdir(current)
    if (entries.length > 0) return
    await rmdir(current)
    current = path.dirname(current)
  }
}

function sortObject(object) {
  return Object.fromEntries(Object.entries(object).sort(([left], [right]) => left.localeCompare(right)))
}

export async function installSkills({
  targetRoot = process.cwd(),
  skillsRoot = bundledSkillsRoot,
  agents,
  force = false,
  dryRun = false,
  packageVersion,
} = {}) {
  const resolvedTarget = path.resolve(targetRoot)
  await assertSafeTargetRoot(resolvedTarget)
  const lock = await readLock(resolvedTarget)
  const selectedAgents = normalizeAgents(agents, lock.files)
  const { desired, skills } = await createDesiredFiles({ skillsRoot, agents: selectedAgents })
  const roots = managedRoots(selectedAgents)
  const previousSelected = new Map(
    Object.entries(lock.files).filter(([relativePath]) => selectedRoot(relativePath, roots)),
  )
  const actions = []
  const conflicts = []
  const inspected = await inspectDesired(resolvedTarget, desired, lock)
  for (const { relativePath, source, destination, current, unchanged } of inspected) {
    if (unchanged) {
      actions.push({ type: 'unchanged', relativePath, destination, source })
    } else if (current.type === 'missing') {
      actions.push({ type: 'create', relativePath, destination, source })
    } else if (current.type !== 'file') {
      conflicts.push(`${relativePath}: 대상이 일반 파일이 아닙니다 (${current.type}).`)
    } else if (current.matches(previousSelected.get(relativePath)?.sha256) || force) {
      actions.push({ type: 'update', relativePath, destination, source })
    } else {
      conflicts.push(`${relativePath}: 로컬에서 수정되었거나 다른 스킬이 이미 사용 중입니다.`)
    }
  }

  for (const [relativePath, previous] of previousSelected) {
    if (desired.has(relativePath)) continue

    await assertSafeDestinationParents(resolvedTarget, relativePath)
    const destination = path.join(resolvedTarget, toNativePath(relativePath))
    const current = await readDestinationState(destination)
    if (current.type === 'missing') continue
    if (current.type !== 'file') {
      conflicts.push(`${relativePath}: 제거 대상이 일반 파일이 아닙니다 (${current.type}).`)
    } else if (current.matches(previous?.sha256) || force) {
      actions.push({ type: 'remove', relativePath, destination })
    } else {
      conflicts.push(`${relativePath}: 로컬 수정본이 있어 제거할 수 없습니다.`)
    }
  }

  if (conflicts.length > 0) {
    throw new SkillPackageError(
      force
        ? '파일 종류 충돌로 설치를 계속할 수 없습니다.'
        : '로컬 변경과 충돌했습니다. 내용을 확인하거나 --force로 패키지 버전을 적용하세요.',
      conflicts,
    )
  }

  if (!dryRun) {
    for (const action of actions) {
      if (action.type === 'unchanged') continue
      if (action.type === 'remove') {
        await unlink(action.destination)
        const root = selectedRoot(action.relativePath, roots)
        await pruneEmptyParents(path.dirname(action.destination), path.join(resolvedTarget, toNativePath(root)))
        continue
      }

      await mkdir(path.dirname(action.destination), { recursive: true })
      await writeFile(action.destination, action.source.contents)
      await chmod(action.destination, action.source.executable ? 0o755 : 0o644)
    }

    const retainedFiles = Object.fromEntries(
      Object.entries(lock.files).filter(
        ([relativePath]) => !previousSelected.has(relativePath),
      ),
    )
    for (const [relativePath, source] of desired) {
      retainedFiles[relativePath] = { sha256: source.hash }
    }

    const info = packageVersion ? { version: packageVersion } : await getPackageInfo()
    const installed = agentsForFiles(retainedFiles)
    const agentVersions = Object.fromEntries(installed.map((agent) =>
      [agent, selectedAgents.includes(agent) ? info.version : lock.agentVersions?.[agent] ?? lock.packageVersion ?? null]))
    const nextLock = {
      schemaVersion: 1,
      packageName: PACKAGE_NAME,
      packageVersion: info.version,
      installedAt: lock.installedAt,
      agents: installed,
      agentVersions,
      files: sortObject(retainedFiles),
    }
    if (!lock.installedAt || actions.some(({ type }) => type !== 'unchanged') || !isDeepStrictEqual(lock, nextLock)) {
      nextLock.installedAt = new Date().toISOString()
      await writeFile(path.join(resolvedTarget, LOCK_FILE), `${JSON.stringify(nextLock, null, 2)}\n`)
    }
  }

  const counts = { create: 0, update: 0, remove: 0, unchanged: 0 }
  for (const action of actions) counts[action.type] += 1

  return {
    targetRoot: resolvedTarget,
    agents: selectedAgents,
    skillNames: skills.map((skill) => skill.name),
    dryRun,
    actions,
    counts,
  }
}

// The agents this project has skills installed for, as the lock file records them.
export async function installedAgents(targetRoot = process.cwd()) {
  return agentsForFiles((await readLock(path.resolve(targetRoot))).files)
}

export async function checkSkills({
  targetRoot = process.cwd(),
  skillsRoot = bundledSkillsRoot,
  agents,
} = {}) {
  const resolvedTarget = path.resolve(targetRoot)
  await assertSafeTargetRoot(resolvedTarget)
  const lock = await readLock(resolvedTarget)
  const selectedAgents = normalizeAgents(agents, lock.files)
  const { desired, skills } = await createDesiredFiles({ skillsRoot, agents: selectedAgents })
  const mismatches = []
  for (const { relativePath, current, unchanged } of await inspectDesired(resolvedTarget, desired, lock)) {
    if (!unchanged) mismatches.push({ type: current.type === 'file' ? 'changed' : current.type, relativePath })
  }

  const roots = managedRoots(selectedAgents)
  for (const relativePath of Object.keys(lock.files)) {
    if (selectedRoot(relativePath, roots) && !desired.has(relativePath)) {
      await assertSafeDestinationParents(resolvedTarget, relativePath)
      const current = await readDestinationState(
        path.join(resolvedTarget, toNativePath(relativePath)),
      )
      if (current.type !== 'missing') mismatches.push({ type: 'stale', relativePath })
    }
  }

  return {
    ok: mismatches.length === 0,
    targetRoot: resolvedTarget,
    agents: selectedAgents,
    skillNames: skills.map((skill) => skill.name),
    mismatches,
  }
}
