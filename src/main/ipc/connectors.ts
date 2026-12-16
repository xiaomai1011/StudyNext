import { IPC } from '@shared/ipc'
import type { ExternalConnectorConfigInput } from '@shared/platform-connector'
import {
  externalConnectorConfigureSchema,
  externalConnectorIdSchema,
  externalConnectorLogoutSchema
} from '@shared/validation'
import { parseInput, type IpcDomainContext } from './context'

function parseConfig(raw: unknown): ExternalConnectorConfigInput {
  const parsed = parseInput(externalConnectorConfigureSchema, raw)
  const out: ExternalConnectorConfigInput = {}
  if (parsed.baseUrl !== undefined) out.baseUrl = parsed.baseUrl
  if (parsed.presetId !== undefined) out.presetId = parsed.presetId
  if (parsed.apiToken !== undefined) out.apiToken = parsed.apiToken
  if (parsed.clearToken !== undefined) out.clearToken = parsed.clearToken
  if (parsed.autoSyncEnabled !== undefined) out.autoSyncEnabled = parsed.autoSyncEnabled
  if (parsed.label !== undefined) out.label = parsed.label
  return out
}

/**
 * 注册扩展平台连接器 IPC（雨课堂 / Canvas / 中国大学MOOC / 智慧树 / .ics 订阅）。
 * 全部通道均经主安全门面的 `handle` / `handleNoArguments` 统一鉴权与只读拦截，
 * 平台标识、配置输入与退出选项均使用共享 Zod schema 严格校验。
 */
export function registerConnectorIpc(ctx: IpcDomainContext): void {
  const { connectors } = ctx.options
  if (!connectors) return
  const { handle, handleNoArguments } = ctx
  handleNoArguments(IPC.connectorsList, () => connectors.listSnapshots())
  handle(IPC.connectorsConfigure, (_event, id, input) =>
    connectors.configure(parseInput(externalConnectorIdSchema, id), parseConfig(input))
  )
  handle(IPC.connectorsOpenLogin, (_event, id) =>
    connectors.openLogin(parseInput(externalConnectorIdSchema, id))
  )
  handle(IPC.connectorsCloseLogin, (_event, id) =>
    connectors.closeLogin(parseInput(externalConnectorIdSchema, id))
  )
  handle(IPC.connectorsCheck, (_event, id) =>
    connectors.check(parseInput(externalConnectorIdSchema, id))
  )
  handle(IPC.connectorsSync, (_event, id) =>
    connectors.sync(parseInput(externalConnectorIdSchema, id))
  )
  handle(IPC.connectorsCancel, (_event, id) =>
    connectors.cancel(parseInput(externalConnectorIdSchema, id))
  )
  handle(IPC.connectorsLogout, (_event, id, options) => {
    const connectorId = parseInput(externalConnectorIdSchema, id)
    const request = parseInput(externalConnectorLogoutSchema, options)
    return connectors.logout(connectorId, { clearLocalData: request?.clearLocalData === true })
  })
  handle(IPC.connectorsExportSkeleton, (_event, id) =>
    connectors.exportSkeleton(parseInput(externalConnectorIdSchema, id))
  )
}
