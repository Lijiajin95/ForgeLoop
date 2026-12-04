/**
 * 生成 CycloneDX 1.5 SBOM（锁定版本）。
 * 只读取 pnpm-lock.yaml，不联网；输出到 dist/sbom.cdx.json。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'
import { fieldOf, parseJsonRecord, recordOf, stringFieldOf } from './support/runtime.ts'

const ROOT = process.cwd()
const lock = recordOf(parse(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8')), 'pnpm-lock.yaml')
const pkg = parseJsonRecord(
  readFileSync(join(ROOT, 'packages/forgeloop/package.json'), 'utf8'),
  '插件清单',
)
const locked = fieldOf(lock, 'packages')

const components = Object.keys(recordOf(locked ?? {}, 'pnpm 包表'))
  .map((key) => {
    const at = key.lastIndexOf('@')
    return { name: key.slice(0, at), version: key.slice(at + 1) }
  })
  .filter(({ name, version }) => name !== '' && version !== '' && !name.includes(':'))
  .map(({ name, version }) => ({
    type: 'library',
    name,
    version,
    purl: `pkg:npm/${name}@${version}`,
  }))
  .sort((left, right) => left.name.localeCompare(right.name))

const packageName = stringFieldOf(pkg, 'name')
const packageVersion = stringFieldOf(pkg, 'version')

const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    component: {
      type: 'application',
      name: packageName,
      version: packageVersion,
      purl: `pkg:npm/${packageName}@${packageVersion}`,
    },
  },
  components,
}

const target = join(ROOT, 'dist/sbom.cdx.json')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, `${JSON.stringify(bom, null, 2)}\n`, 'utf8')
console.log(`[sbom] ${components.length} 个组件 → dist/sbom.cdx.json`)
