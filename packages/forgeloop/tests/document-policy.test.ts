import { describe, expect, it } from 'vitest'
import { documentViolations } from '../../../scripts/ts/document-policy.js'

const retained = [
  'AGENTS.md',
  'CONTRIBUTING.md',
  'README.md',
  'packages/forgeloop/README.md',
  '.agents/skills/frontend-design/SKILL.md',
  '.agents/skills/frontend-design/LICENSE.txt',
]

describe('versioned repository documents', () => {
  it('accepts the six entry and license files next to source and contracts', () => {
    expect(
      documentViolations([
        ...retained,
        'packages/forgeloop/icon.svg',
        'contracts/architecture.json',
        'scripts/ts/change.ts',
      ]),
    ).toEqual([])
  })
  it.each([
    'docs/results.json',
    'docs/new.yml',
    'secret.MD',
    'guide.mdx',
    'review.html',
    'legacy/plan.pdf',
    'notes.txt',
    'samples/mock.PNG',
    'docs/README.md',
    'a/readme.rst',
  ])('rejects %s', (path) => {
    expect(documentViolations([...retained, path])).toEqual([path])
  })
  it('rejects loss of required files even when renamed', () => {
    expect(documentViolations([...retained.slice(0, 5), 'license.txt']).sort()).toEqual([
      '.agents/skills/frontend-design/LICENSE.txt',
      'license.txt',
    ])
  })
})
