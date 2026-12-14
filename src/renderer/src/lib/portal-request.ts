/** Check ownership between every asynchronous step; never let an old request report UI state. */
export async function runPortalRequest<State>(request: {
  isCurrent: () => boolean
  prepare: () => Promise<void> | void
  waitForLayout: () => Promise<void>
  open: () => Promise<void>
  readState: () => Promise<State>
  report: (state: State) => void
  fail: (error: unknown) => void
}): Promise<void> {
  try {
    await request.prepare()
    if (!request.isCurrent()) return
    await request.waitForLayout()
    if (!request.isCurrent()) return
    await request.open()
    if (!request.isCurrent()) return
    const state = await request.readState()
    if (request.isCurrent()) request.report(state)
  } catch (error) {
    if (request.isCurrent()) request.fail(error)
  }
}
