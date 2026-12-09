/**
 * 分析尝试序号在派发前就要确定，而落库发生在派发之后。只看已落库行数会让
 * 「首次派发失败但还没来得及落库」的情形在重试时算出同一序号，从而复用同一
 * 子会话身份并撞上重放守卫。这里把已落库的最大序号与本次运行已预留的序号
 * 取较大者，保证同一运行内每次派发都拿到新号。
 */
export function nextAttemptNumber(persistedMax: number, reserved: number): number {
  return Math.max(persistedMax, reserved) + 1
}
