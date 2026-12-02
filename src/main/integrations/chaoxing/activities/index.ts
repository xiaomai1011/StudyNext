import type { DatabaseSync } from 'node:sqlite'
import type { SessionHttpClient } from '../session-client'
import { ChaoxingActivityClient } from './client'
import type { ChaoxingActivityClientOptions } from './client'
import { CourseActivityRepository } from './repository'
import { ChaoxingActivityService } from './service'
import type { ChaoxingActivityServiceOptions } from './service'

export * from './types'
export * from './parser'
export * from './client'
export * from './repository'
export * from './service'
export * from './course'

export interface ChaoxingActivityModuleOptions {
  clientOptions?: ChaoxingActivityClientOptions
  serviceOptions?: ChaoxingActivityServiceOptions
}

/**
 * 组装独立的活动模块。调用方只需提供 Store 的 DatabaseSync 与 Portal Session 的
 * SessionHttpClient；不修改 Store、IPC、preload 或现有同步生命周期。
 */
export function createChaoxingActivityModule(input: {
  db: DatabaseSync
  session: SessionHttpClient
  options?: ChaoxingActivityModuleOptions
}): {
  repository: CourseActivityRepository
  client: ChaoxingActivityClient
  service: ChaoxingActivityService
} {
  const repository = new CourseActivityRepository(input.db)
  const client = new ChaoxingActivityClient(input.session, input.options?.clientOptions)
  const service = new ChaoxingActivityService(client, repository, input.options?.serviceOptions)
  return { repository, client, service }
}
