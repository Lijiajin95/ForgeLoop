import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from '../records/db.js'
import { LibraryStore } from '../records/library-store.js'
import {
  reviewHistory,
  reviewKey,
  reviewedMappings,
  type SemanticReview,
} from '../records/architecture-semantic-reviews.js'
import { libraryVersionAt } from './library-versions.js'
import type {
  CommitEvidence,
  GitCitation,
  LibraryEntrySnapshot,
} from '../domain/architecture-semantic-mapping.js'

interface LibraryInput {
  readonly recordsRoot: string | null
  readonly project: string
  readonly cutoff: string
  readonly commits: readonly CommitEvidence[]
  readonly productionFiles?: readonly string[]
}

export function* libraryGitReferences(body: string) {
  const references = /\[git\]\s+(?:[a-f0-9]{40}|[a-f0-9]{64})\s*·\s*[^·\n]+/g
  for (const match of body.matchAll(references)) {
    const reference = match[0]
    const divider = reference.indexOf('·')
    yield {
      sha: reference.slice('[git]'.length, divider).trim(),
      paths: reference.slice(divider + 1).trim(),
    }
  }
}

function citationPaths(text: string, files: readonly string[]) {
  const paths = text.split(',').map((path) => path.trim())
  const explicit = paths.some((path) => path.includes('/') || /\.[jt]sx?$/.test(path))
  return files.filter(
    (path) =>
      (!explicit || paths.includes(path)) &&
      !/(?:^|\/)(?:tests?|__tests__|fixtures)\/|\.(?:spec|test)\./.test(path),
  )
}

function verifiedCitations(
  entry: { id: string; version: number; digest: string; body: string },
  commits: ReadonlyMap<string, readonly string[]>,
) {
  const { id, version, digest, body } = entry
  const citations: GitCitation[] = []
  for (const { sha, paths } of libraryGitReferences(body)) {
    const files = commits.get(sha)
    if (!files) continue
    for (const file of citationPaths(paths, files)) {
      citations.push({ id, version, sha, path: file, digest })
    }
  }
  return citations
}

export function semanticLibraryInput(input: LibraryInput) {
  const { recordsRoot, project } = input
  const cutoff = Date.parse(input.cutoff)
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(project) || !Number.isFinite(cutoff))
    throw new Error('项目身份或观测时间无效')
  const library: LibraryEntrySnapshot[] = []
  const citations: GitCitation[] = []
  const diagnostics: string[] = []
  const result = { library, citations, diagnostics }
  if (recordsRoot === null) return result
  const path = join(recordsRoot, 'projects', project, 'records.sqlite')
  if (!existsSync(path)) return result
  const db = Database.open(path, { readOnly: true })
  try {
    db.handle.exec('BEGIN')
    const store = new LibraryStore(db)
    const commits = new Map(input.commits.map((commit) => [commit.sha, commit.files]))
    for (const row of store.list()) {
      if (row.missing) continue
      const value = libraryVersionAt({ recordsRoot, library: store, row, cutoff })
      if (value === 'superseded') continue
      if (typeof value === 'string') {
        diagnostics.push(row.id + ' · ' + value)
        continue
      }
      const status = value.confirmed ? 'confirmed' : 'draft'
      const version = value.version
      library.push({ id: row.id, status, versions: [{ version, status, body: value.body }] })
      citations.push(
        ...verifiedCitations(
          { id: row.id, version, body: value.body, digest: value.digest },
          commits,
        ),
      )
    }
    const decisions = new Map<string, SemanticReview>()
    for (const review of reviewHistory(db.handle, project, input.cutoff)) {
      if (commits.has(review.commit)) decisions.set(reviewKey(review), review)
    }
    const production = new Set(input.productionFiles)
    const active = new Map<string, SemanticReview>()
    const remaining = citations.filter((citation) => {
      const key = reviewKey(citation)
      const decision = decisions.get(key)
      if (!decision) return true
      if (decision.action === 'confirm' && !production.has(decision.target)) {
        diagnostics.push(decision.id + ' · reviewed-file-missing · ' + decision.target)
        return true
      }
      active.set(key, decision)
      return false
    })
    return {
      library,
      citations: remaining,
      diagnostics,
      mappings: [...active.values()].flatMap(reviewedMappings),
    }
  } finally {
    db.close()
  }
}
