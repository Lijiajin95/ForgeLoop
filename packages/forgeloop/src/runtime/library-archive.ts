import { createHash } from 'node:crypto'
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { LIBRARY_DOC_DIR, LIBRARY_HEADER } from '../domain/library.js'
import { RebuildError, type RebuildPublishItem } from '../domain/library-rebuild.js'
import { TAXONOMY_PATH, type LibraryTaxonomy } from '../domain/library-taxonomy.js'
import { loadLibrary, type LoadedLibrary } from './library-docs.js'
import { saveTaxonomy } from './library-taxonomy.js'
import { resolveProjectDoc } from './project-docs.js'

interface ArchiveFile {
  readonly current: string
  readonly archive: string
  readonly digest: string
}

export interface LibraryArchive {
  readonly projectPath: string
  readonly files: readonly [ArchiveFile, ArchiveFile]
}

interface LibraryReplacement {
  readonly snapshot: LibraryArchive
  readonly items: readonly RebuildPublishItem[]
  readonly taxonomy: LibraryTaxonomy
  readonly limit: number
}

function hashFileTree(path: string): string {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return ''
  const digest = createHash('sha256')
  if (stat.isSymbolicLink()) return digest.update('link:').update(readlinkSync(path)).digest('hex')
  if (stat.isFile()) return digest.update('file:').update(readFileSync(path)).digest('hex')
  if (!stat.isDirectory()) throw new RebuildError('需求库包含无法归档的文件类型')
  const children = readdirSync(path)
    .sort()
    .map((name) => [name, hashFileTree(join(path, name))])
  return digest.update('directory:').update(JSON.stringify(children)).digest('hex')
}

function captureFile(current: string, archive: string): ArchiveFile {
  const digest = hashFileTree(current)
  if (digest)
    cpSync(current, archive, {
      recursive: true,
      force: false,
      errorOnExist: true,
      verbatimSymlinks: true,
    })
  if (hashFileTree(archive) !== digest) throw new RebuildError('需求库归档校验失败')
  return { current, archive, digest }
}

function archiveLocation(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path)
  return join(archiveLocation(dirname(path)), basename(path))
}

export function archiveLibrary(projectPath: string, reportPath: string): LibraryArchive {
  const root = realpathSync(projectPath)
  const directory = join(root, LIBRARY_DOC_DIR)
  const archive = archiveLocation(resolve(reportPath, 'archive'))
  const relativeArchive = relative(directory, archive)
  if (
    relativeArchive === '' ||
    (!relativeArchive.startsWith(`..${sep}`) &&
      relativeArchive !== '..' &&
      !isAbsolute(relativeArchive))
  ) {
    throw new RebuildError('需求库归档必须位于活跃库目录外')
  }
  for (const path of [`${LIBRARY_DOC_DIR}/.archive-check.md`, TAXONOMY_PATH]) {
    const target = resolveProjectDoc(root, path)
    if (!target.ok || target.relative !== path)
      throw new RebuildError('需求库路径超出项目范围或不可写')
  }
  mkdirSync(archive, { recursive: true })
  return {
    projectPath: root,
    files: [
      captureFile(directory, join(archive, 'library')),
      captureFile(join(root, TAXONOMY_PATH), join(archive, 'library-index.md')),
    ],
  }
}

function stageLibrary(
  stage: string,
  { snapshot, items, taxonomy, limit }: LibraryReplacement,
): LoadedLibrary {
  const folder = join(stage, LIBRARY_DOC_DIR)
  mkdirSync(folder, { recursive: true })
  const archivedLibrary = snapshot.files[0].archive
  const readme = join(archivedLibrary, 'README.md')
  if (
    lstatSync(readme, { throwIfNoEntry: false })?.isFile() &&
    !readFileSync(readme, 'utf8')
      .replace(/^\uFEFF/, '')
      .startsWith(LIBRARY_HEADER)
  ) {
    copyFileSync(readme, join(folder, 'README.md'))
  }
  for (const item of items) {
    const file = join(stage, item.path)
    if (dirname(file) !== folder) throw new RebuildError('重建条目路径超出需求库')
    writeFileSync(file, item.content, { flag: 'wx' })
  }
  saveTaxonomy(stage, taxonomy)
  return loadLibrary(stage, limit)
}

function swapFiles(snapshot: LibraryArchive, stage: string, complete: () => void): void {
  for (const file of snapshot.files) {
    if (hashFileTree(file.current) !== file.digest)
      throw new RebuildError('重建期间需求库已修改，本轮保持现有库')
  }
  const moves: Array<{ from: string; to: string }> = []
  const move = (from: string, to: string) => {
    renameSync(from, to)
    moves.push({ from, to })
  }
  try {
    for (const [index, file] of snapshot.files.entries()) {
      if (file.digest) move(file.current, join(stage, `previous-${index}`))
      move(join(stage, relative(snapshot.projectPath, file.current)), file.current)
    }
    complete()
  } catch (error) {
    for (const { from, to } of moves.reverse()) renameSync(to, from)
    throw error
  }
}

export function publishRebuiltLibrary(
  input: LibraryReplacement,
  sync: (library: LoadedLibrary) => void,
): void {
  const { snapshot } = input
  const parent = dirname(join(snapshot.projectPath, LIBRARY_DOC_DIR))
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(join(parent, '.library-stage-'))
  let committed = false
  try {
    const library = stageLibrary(stage, input)
    swapFiles(snapshot, stage, () => {
      sync(library)
    })
    committed = true
  } finally {
    if (committed || !readdirSync(stage).some((name) => name.startsWith('previous-'))) {
      rmSync(stage, { recursive: true, force: true })
    }
  }
}
