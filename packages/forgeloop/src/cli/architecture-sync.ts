import { join } from 'node:path'
import { Database } from '../records/db.js'
import { Repository } from '../records/repository.js'
import { architectureCommitSha } from '../records/architecture-metrics.js'
import { errorMessage } from '../domain/errors.js'
import { syncArchitectureMainline } from '../runtime/architecture-collector.js'
import { redactText } from '../runtime/log.js'

async function main() {
  const [project, recordsRoot, head] = process.argv.slice(2)
  if (
    project === undefined ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(project) ||
    recordsRoot === undefined ||
    recordsRoot.length === 0 ||
    !architectureCommitSha(head)
  )
    throw new Error('需要项目、记录根和完整主线提交')
  const controller = new AbortController()
  process.once('SIGTERM', () => controller.abort())
  const db = Database.open(join(recordsRoot, 'projects', project, 'records.sqlite'))
  try {
    await syncArchitectureMainline(
      new Repository(db),
      { project, recordsRoot, projectPath: process.cwd() },
      head,
      controller.signal,
    )
  } finally {
    db.close()
  }
}
void main().catch((error: unknown) => {
  console.error(redactText(errorMessage(error)).slice(0, 380))
  process.exitCode = 1
})
