import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { Database } from '../records/db.js'
import { Repository } from '../records/repository.js'
import { evaluateArchitecture } from '../runtime/architecture-evaluation.js'

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: 'string' },
      workspace: { type: 'string' },
      'records-root': { type: 'string' },
      commit: { type: 'string' },
    },
  })
  const project = values.project
  if (
    project === undefined ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(project) ||
    values.workspace === undefined ||
    values.workspace === '' ||
    values['records-root'] === undefined ||
    values['records-root'] === '' ||
    values.commit === undefined ||
    values.commit === ''
  )
    throw new Error('需要 --project、--workspace、--records-root 和 --commit（完整 SHA）')
  const recordsRoot = resolve(values['records-root'])
  const path = join(recordsRoot, 'projects', project, 'records.sqlite')
  if (!existsSync(path)) throw new Error('项目 SQLite 不存在')
  const db = Database.open(path)
  try {
    const repo = new Repository(db)
    const result = await evaluateArchitecture(
      repo,
      { project, recordsRoot, projectPath: resolve(values.workspace) },
      values.commit,
    )
    if (!result.ok) throw new Error(result.message)
    console.log(
      JSON.stringify(
        {
          commit: values.commit,
          review: repo.architectureMetrics
            .history(project)
            .find((point) => point.commit === values.commit)?.evidence?.['library-mapping-review'],
        },
        null,
        2,
      ),
    )
  } finally {
    db.close()
  }
}
main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
