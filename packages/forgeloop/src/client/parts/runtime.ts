export let ReactRuntime: typeof import('react')
export let h: typeof import('react').createElement

export function initReactRuntime(require: (name: 'react') => typeof import('react')) {
  ReactRuntime = require('react')
  h = ReactRuntime.createElement
}
