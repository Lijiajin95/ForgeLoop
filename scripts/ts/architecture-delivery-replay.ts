import { DatabaseSync } from 'node:sqlite'
import { resolve } from 'node:path'
import { archivedDeliveryCosts } from '../../packages/forgeloop/src/records/architecture-delivery.ts'
export function replayDelivery(source: DatabaseSync, output: DatabaseSync, run: string) {
  if (!run.trim() || source === output) throw new Error('需要独立的回放库和运行身份')
  source.exec('BEGIN')
  try {
    const rows = archivedDeliveryCosts(source)
    output.exec('BEGIN IMMEDIATE')
    try {
      output.exec(`CREATE TABLE IF NOT EXISTS architecture_delivery_replay (
 run_id TEXT NOT NULL,project TEXT NOT NULL,req_id TEXT NOT NULL,payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
 PRIMARY KEY(run_id,project,req_id))`)
      const insert = output.prepare(
        'INSERT INTO architecture_delivery_replay VALUES(?,?,?,?) ON CONFLICT(run_id,project,req_id) DO UPDATE SET payload_json=excluded.payload_json',
      )
      for (const row of rows) insert.run(run, row.project, row.id, JSON.stringify(row))
      output.exec('COMMIT')
      return rows
    } catch (error) {
      output.exec('ROLLBACK')
      throw error
    }
  } finally {
    source.exec('ROLLBACK')
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === import.meta.filename) {
  const [run = '', source = '', dest = ''] = process.argv.slice(2)
  if (!source || !dest || !run || resolve(source) === resolve(dest))
    throw new Error('需要运行标识、只读归档库和独立的目标 SQLite')
  const input = new DatabaseSync(source, { readOnly: true })
  try {
    const output = new DatabaseSync(dest)
    try {
      const rows = replayDelivery(input, output, run)
      console.log(run, rows.length)
    } finally {
      output.close()
    }
  } finally {
    input.close()
  }
}
