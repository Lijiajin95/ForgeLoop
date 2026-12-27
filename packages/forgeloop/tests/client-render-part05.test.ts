import { describe, expect, it } from 'vitest'
import {
  BOARD_CSS,
  OPS_CSS,
  PAGE_CSS,
  POLISH_CSS,
  PRODUCT_CSS,
  RELIABILITY_CSS,
} from '../src/client/parts/part-05'

describe('part-05 style exports', () => {
  it('ships every board stylesheet', () => {
    expect(BOARD_CSS).toContain('.flb-root')
    expect(OPS_CSS).toContain('.flb-ops-grid')
    expect(PRODUCT_CSS).toContain('.flb-product-pane')
    expect(RELIABILITY_CSS).toContain('.flb-rel-pane')
    expect(POLISH_CSS).toContain('.flb-progress')
    expect(PAGE_CSS).toContain('.flb-pagenav')
    for (const css of [BOARD_CSS, OPS_CSS, PRODUCT_CSS, RELIABILITY_CSS, POLISH_CSS, PAGE_CSS]) {
      expect(css.length).toBeGreaterThan(100)
    }
  })
})
