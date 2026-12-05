export let ReactRuntime: typeof import('react')
export let h: typeof import('react').createElement

function isReactModule(value: unknown): value is typeof import('react') {
  return typeof value === 'object' && value !== null && 'createElement' in value
}

export function initReactRuntime(require: (name: 'react') => unknown) {
  const module = require('react')
  if (!isReactModule(module)) throw new Error('react 模块缺少 createElement')
  ReactRuntime = module
  h = ReactRuntime.createElement
}
