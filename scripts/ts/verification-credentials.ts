import { readFileSync } from 'node:fs'

/**
 * 正式 DSH 把 provider 密钥按 `apiKeyEnv` 名称存进 .credentials.yaml。容器内的
 * 验收进程需要它们，但按产品约定不要求所有者导出环境变量、也不共享可写的正式
 * 凭据库。这里只从该文件读出调用方明确需要的键名，其余内容不解析、不外传。
 */
export function credentialsFor(names: readonly string[], file: string): Record<string, string> {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return {}
  }
  const values: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const match = /^([A-Z][A-Z0-9_]*)\s*:\s*(.+)$/u.exec(line.trim())
    if (!match) continue
    const name = match[1]
    const rawText = match[2]
    if (name === undefined || rawText === undefined) continue
    if (!names.includes(name)) continue
    const raw = rawText.trim()
    const value = raw.replace(/^['"]/u, '').replace(/['"]$/u, '')
    if (value !== '') values[name] = value
  }
  return values
}
