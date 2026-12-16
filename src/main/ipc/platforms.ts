import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, dialog } from 'electron'
import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { JWXT_CAPTURE_KINDS } from '@shared/jwxt-contract'
import type { ChaoxingWebLoginResult } from '@shared/types'
import {
  ananasObjectIdSchema,
  jwxtAdapterOverrideSchema,
  jwxtLoginEntryUrlSchema,
  unipusLogoutSchema,
  unipusSyncIpcSchema
} from '@shared/validation'
import { UserFacingError } from '../lib/errors'
import { sessionAccountIdForPlatformUid, type WorkspaceAccount } from '../storage/workspaces'
import { parseInput, parseOperationId, type IpcDomainContext } from './context'

/**
 * 注册平台同步与会话域 IPC（学习通 / 教务系统 / U校园 / 通用同步状态）。
 * 所有通道均通过主安全门面的 `handle` / `handleNoArguments` 统一鉴权与只读拦截。
 */
export function registerPlatformIpc(ctx: IpcDomainContext): void {
  const {
    options: {
      store,
      scheduler,
      sync,
      chaoxing,
      unipus,
      jwxt,
      workspaces,
      getWindow,
      requestLogoutToSafeWorkspace,
      requestRestartForVerifiedAccount
    },
    handle,
    handleNoArguments,
    requireVerifiedActiveAccount,
    persistAuthenticatedSessionCookies,
    effectiveSyncStatus
  } = ctx

  handle(IPC.syncStatus, () => effectiveSyncStatus())
  handle(IPC.syncRun, async (_event, operationId?: unknown) => {
    const opId = parseOperationId(operationId)
    const status = await chaoxing.syncWithAuthCheck(false, {
      ...(opId ? { operationId: opId } : {}),
      beforePull: (signal) => requireVerifiedActiveAccount(signal)
    })
    if (status.lastOperationState === 'cancelled') {
      return effectiveSyncStatus(status)
    }
    if (status.lastRunStage === 'auth' && status.authState !== 'authenticated') {
      sync.recordSessionResult({
        state: 'not_configured',
        message: '请先在 Portal 登录学习通，再执行同步',
        detail: status.detail ?? status.message,
        lastSuccessAt: status.lastCompleteSyncAt ?? null
      })
    }
    if (status.authState === 'authenticated') scheduler.refresh()
    await persistAuthenticatedSessionCookies(status)
    return effectiveSyncStatus(status)
  })

  handle(IPC.chaoxingStatus, () => chaoxing.getStatus())
  handle(IPC.chaoxingCheck, async (_event, operationId?: unknown) => {
    const status = await chaoxing.checkWithOperation(parseOperationId(operationId))
    await persistAuthenticatedSessionCookies(status)
    return status
  })
  handle(IPC.chaoxingCompleteWebLogin, async (_event, ...args): Promise<ChaoxingWebLoginResult> => {
    parseInput(z.tuple([]), args)
    const op = chaoxing.beginOwnedOperation('auth_check')
    try {
      const { status, liveUid } = await chaoxing.checkLiveIdentity(op.signal)
      op.assertActive()
      if (status.authState !== 'authenticated' || !liveUid) {
        return { status, accountBound: false, workspaceRestarting: false, platformUid: null }
      }
      await persistAuthenticatedSessionCookies(status)
      op.assertActive()
      const targetAccount: WorkspaceAccount = {
        id: sessionAccountIdForPlatformUid(liveUid),
        platformUid: liveUid,
        displayName: status.displayName,
        school: status.school
      }
      const workspace = workspaces.ensureWorkspaceForAccount(targetAccount)
      const workspaceRestarting =
        store.readOnly || store.workspaceId !== workspace.id || store.accountId !== targetAccount.id
      op.commit()
      if (workspaceRestarting) requestRestartForVerifiedAccount(targetAccount)
      else workspaces.setActive(workspace.id)
      return { status, accountBound: true, workspaceRestarting, platformUid: liveUid }
    } finally {
      chaoxing.finishOwnedOperation(op.id)
    }
  })
  handle(IPC.chaoxingSync, async (_event, force, operationId?: unknown) => {
    const opId = parseOperationId(operationId)
    const status = await chaoxing.sync(force === true, {
      ...(opId ? { operationId: opId } : {}),
      beforePull: (signal) => requireVerifiedActiveAccount(signal)
    })
    await persistAuthenticatedSessionCookies(status)
    scheduler.refresh()
    return status
  })
  handle(IPC.chaoxingRetryCourse, async (_event, courseId, operationId?: unknown) => {
    if (typeof courseId !== 'string' || courseId.length === 0 || courseId.length > 200) {
      throw new Error('课程 ID 无效')
    }
    const opId = parseOperationId(operationId)
    const status = await chaoxing.retryCourse(courseId, {
      ...(opId ? { operationId: opId } : {}),
      beforePull: (signal) => requireVerifiedActiveAccount(signal)
    })
    scheduler.refresh()
    return status
  })
  handle(IPC.chaoxingCancel, (_event, operationId?: unknown) =>
    chaoxing.cancel(parseOperationId(operationId))
  )
  const courseScoreId = z.string().trim().min(1).max(120)
  handle(IPC.chaoxingCourseScoreOverview, (_event, courseId) => {
    const id = parseInput(courseScoreId, courseId)
    return store.getCourse(id)?.source === 'unipus'
      ? unipus.courseScoreOverview(id)
      : chaoxing.fetchCourseScoreOverview(id, {
          beforePull: (signal) => requireVerifiedActiveAccount(signal)
        })
  })
  handle(IPC.chaoxingPdfPreview, (_event, objectId) =>
    chaoxing.fetchPdfPreview(parseInput(ananasObjectIdSchema, objectId))
  )
  handle(IPC.chaoxingLogout, (_event, ...args) => {
    parseInput(z.tuple([]), args)
    return requestLogoutToSafeWorkspace()
  })

  handleNoArguments(IPC.jwxtSnapshot, () => jwxt.getSnapshot())
  handle(IPC.jwxtOpenLogin, (_event, ...args) => {
    const [options] = parseInput(
      z.tuple([z.object({ forceLogin: z.boolean().optional() }).strict().optional()]),
      args.length ? args : [undefined]
    )
    return jwxt.openLogin(options)
  })
  handleNoArguments(IPC.jwxtCloseLogin, () => jwxt.closeLogin())
  handleNoArguments(IPC.jwxtCheck, () => jwxt.checkSession())
  handleNoArguments(IPC.jwxtSync, () => jwxt.syncNow())
  handleNoArguments(IPC.jwxtCancel, () => jwxt.cancelSync())
  handle(IPC.jwxtConfigure, (_event, ...args) => {
    const [url, loginEntryUrl, adapterOverride] = parseInput(
      z.tuple([
        z.string().trim().max(2048),
        jwxtLoginEntryUrlSchema.optional(),
        jwxtAdapterOverrideSchema.optional()
      ]),
      args
    )
    return jwxt.configure(url, loginEntryUrl, adapterOverride)
  })
  const jwxtDomainArgs = z.tuple([z.string().trim().min(1).max(253)])
  handle(IPC.jwxtTrustDomain, (_event, ...args) =>
    jwxt.trustDomain(parseInput(jwxtDomainArgs, args)[0])
  )
  handle(IPC.jwxtRemoveTrustedDomain, (_event, ...args) =>
    jwxt.removeTrustedDomain(parseInput(jwxtDomainArgs, args)[0])
  )
  handle(IPC.jwxtCapturePage, (_event, ...args) => {
    const [kind, commit] = parseInput(z.tuple([z.enum(JWXT_CAPTURE_KINDS), z.boolean()]), args)
    return jwxt.captureCurrentPage(kind, commit)
  })
  handleNoArguments(IPC.jwxtExportSkeleton, () => jwxt.exportRedactedSkeleton())
  handle(IPC.jwxtSaveSkeletonFile, async (_event, ...args) => {
    const [format] = parseInput(
      z.tuple([z.enum(['json', 'markdown']).optional()]),
      args.length ? args : [undefined]
    )
    const report = jwxt.getLastRedactedSkeleton()
    if (!report) {
      throw new UserFacingError('JWXT_SKELETON_EMPTY', '请先采集当前教务页面的脱敏 DOM 骨架。')
    }
    const mode = format ?? 'json'
    const isMarkdown = mode === 'markdown'
    const content = isMarkdown ? report.issueMarkdown : report.skeletonJson
    const stamp = new Date().toISOString().slice(0, 10)
    const ext = isMarkdown ? 'md' : 'json'
    const window = getWindow()
    const dialogOptions: Electron.SaveDialogOptions = {
      title: isMarkdown ? '保存脱敏教务适配反馈（Markdown）' : '保存脱敏教务 DOM 骨架（JSON）',
      defaultPath: join(
        app.getPath('documents'),
        `studynext-jwxt-skeleton-${report.detectedVendorHint}-${stamp}.${ext}`
      ),
      filters: isMarkdown
        ? [{ name: 'Markdown 反馈模板', extensions: ['md'] }]
        : [{ name: '脱敏 DOM 骨架 JSON', extensions: ['json'] }]
    }
    const result = window
      ? await dialog.showSaveDialog(window, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions)
    if (result.canceled || !result.filePath) {
      return { saved: false, filePath: null, bytes: 0 }
    }
    writeFileSync(result.filePath, content, 'utf8')
    return { saved: true, filePath: result.filePath, bytes: Buffer.byteLength(content, 'utf8') }
  })
  handle(IPC.jwxtSetCourseLink, (_event, ...args) => {
    const id = z.string().trim().min(1).max(200)
    const [key, target, mode] = parseInput(
      z.tuple([id, id.nullable(), z.enum(['auto', 'manual', 'unlinked'])]),
      args
    )
    return jwxt.setCourseLink(key, target, mode)
  })
  handle(IPC.jwxtLogout, (_event, ...args) => {
    const [request] = parseInput(
      z.tuple([z.strictObject({ clearLocalData: z.boolean().optional() }).optional()]),
      args.length ? args : [undefined]
    )
    return jwxt.logout({ clearLocalData: request?.clearLocalData === true })
  })

  handleNoArguments(IPC.unipusStatus, () => unipus.getStatus())
  handleNoArguments(IPC.unipusCheck, () => unipus.checkAuth())
  handleNoArguments(IPC.unipusOpenLogin, () => unipus.openLoginWindow())
  handleNoArguments(IPC.unipusCompleteWebLogin, () => unipus.completeWebLogin())
  handleNoArguments(IPC.unipusCancel, () => unipus.cancel())
  handle(IPC.unipusSync, (_event, ...args) => {
    const [request] = parseInput(
      z.tuple([unipusSyncIpcSchema]),
      args.length === 0 ? [undefined] : args
    )
    return unipus.syncWithAuthCheck({
      force: request?.force === true,
      ...(request?.reason ? { reason: request.reason } : {})
    })
  })
  handle(IPC.unipusLogout, (_event, ...args) => {
    const [request] = parseInput(
      z.tuple([unipusLogoutSchema]),
      args.length === 0 ? [undefined] : args
    )
    return unipus.logout({ clearLocalData: request?.clearLocalData === true })
  })
  handle(IPC.unipusCourseScoreOverview, (_event, ...args) => {
    const [id] = parseInput(z.tuple([courseScoreId]), args)
    return unipus.courseScoreOverview(id)
  })
}
