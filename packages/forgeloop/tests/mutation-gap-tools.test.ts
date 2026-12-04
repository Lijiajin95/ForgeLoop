import { describe, expect, it } from 'vitest'
import { buildTools } from '../src/tools.js'
import { resolveConfig } from '../src/config.js'
import { ForgeLoopRuntime } from '../src/runtime/service.js'

describe('tool surface', () => {
  it('keeps names, descriptions, parameters and output schemas stable', () => {
    const runtime = new Proxy(ForgeLoopRuntime.prototype, {
      get: () => () => ({ ok: true, message: '', data: {} }),
    })
    const config = resolveConfig({
      project: 'demo',
      projectPath: '/tmp/demo',
      recordsRoot: '/tmp/demo/.forgeloop',
    })
    const tools = buildTools(runtime, config)
    expect(
      tools.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
        output: tool.output.schema,
      })),
    ).toMatchSnapshot()
  })
})
