/**
 * 生成 CycloneDX 1.5 SBOM（锁定版本）。
 * 只读取 pnpm-lock.yaml，不联网；输出到 dist/sbom.cdx.json。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { parse } from 'yaml'

const ROOT = process.cwd()
const lock = parse(readFileSync(join(ROOT, 'pnpm-lock.yaml'), 'utf8')) as {
  packages?: Record<string, unknown>
}
const pkg = JSON.parse(readFileSync(join(ROOT, 'packages/forgeloop/package.json'), 'utf8')) as {
  name: string
  version: string
}

const components = Object.keys(lock.packages ?? {})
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

const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  version: 1,
  metadata: {
    timestamp: new Date().toISOString(),
    component: {
      type: 'application',
      name: pkg.name,
      version: pkg.version,
      purl: `pkg:npm/${pkg.name}@${pkg.version}`,
    },
  },
  components,
}

const target = join(ROOT, 'dist/sbom.cdx.json')
mkdirSync(dirname(target), { recursive: true })
writeFileSync(target, `${JSON.stringify(bom, null, 2)}\n`, 'utf8')
console.log(`[sbom] ${components.length} 个组件 → dist/sbom.cdx.json`)
