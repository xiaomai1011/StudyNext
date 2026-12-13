import type { ExtractedDocumentResult } from '../materials/document-extractor'

const MAX_ACTIVE_EXTRACTIONS = 2
// Keep the budget across bridge replacements (e.g. a workspace switch while an
// old parse is still unwinding).
let active = 0
const queued = new Set<() => void>()

type Extract = (signal: AbortSignal) => Promise<ExtractedDocumentResult>

function schedule(extract: Extract, signal: AbortSignal): Promise<ExtractedDocumentResult> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      queued.delete(start)
      reject(signal.reason)
    }
    const start = (): void => {
      queued.delete(start)
      signal.removeEventListener('abort', abort)
      active += 1
      void Promise.resolve()
        .then(() => {
          signal.throwIfAborted()
          return extract(signal)
        })
        .then(resolve, reject)
        .finally(() => {
          active -= 1
          queued.values().next().value?.()
        })
    }
    if (signal.aborted) reject(signal.reason)
    else if (active < MAX_ACTIVE_EXTRACTIONS) start()
    else {
      queued.add(start)
      signal.addEventListener('abort', abort, { once: true })
    }
  })
}

interface ExtractionJob {
  controller: AbortController
  result: Promise<ExtractedDocumentResult>
  waiters: number
}

export class MaterialExtractionQueue {
  private readonly jobs = new Map<string, ExtractionJob>()

  async extract(
    key: string,
    extract: Extract,
    signal: AbortSignal
  ): Promise<ExtractedDocumentResult> {
    signal.throwIfAborted()
    let job = this.jobs.get(key)
    if (!job || job.controller.signal.aborted) {
      const controller = new AbortController()
      const result = schedule(extract, controller.signal).finally(() => {
        if (this.jobs.get(key)?.controller === controller) this.jobs.delete(key)
      })
      job = { controller, result, waiters: 0 }
      this.jobs.set(key, job)
    }
    return this.waitFor(job, signal)
  }

  private waitFor(job: ExtractionJob, signal: AbortSignal): Promise<ExtractedDocumentResult> {
    job.waiters += 1
    return new Promise((resolve, reject) => {
      const release = (): void => {
        signal.removeEventListener('abort', abort)
        job.waiters -= 1
      }
      const abort = (): void => {
        release()
        if (job.waiters === 0) job.controller.abort(signal.reason)
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      void job.result.then(
        (result) => {
          if (!signal.aborted) release()
          resolve(result)
        },
        (error: unknown) => {
          if (!signal.aborted) release()
          reject(error)
        }
      )
    })
  }
}
