import { EXTERNAL_CONNECTOR_IDS, type ExternalConnectorId } from '@shared/platform-connector'
import type { ExternalPlatformAdapter } from './types'
import { canvasAdapter } from './adapters/canvas'
import { icsSubscriptionAdapter } from './adapters/ics-subscription'
import { moocAdapter } from './adapters/mooc'
import { yuketangAdapter } from './adapters/yuketang'
import { zhihuishuAdapter } from './adapters/zhihuishu'
export const EXTERNAL_PLATFORM_ADAPTERS: Readonly<
  Record<ExternalConnectorId, ExternalPlatformAdapter>
> = {
  yuketang: yuketangAdapter,
  canvas: canvasAdapter,
  mooc: moocAdapter,
  zhihuishu: zhihuishuAdapter,
  ics_subscription: icsSubscriptionAdapter
}
export function getExternalPlatformAdapter(id: ExternalConnectorId): ExternalPlatformAdapter {
  return EXTERNAL_PLATFORM_ADAPTERS[id]
}
export function listExternalPlatformAdapters(): ExternalPlatformAdapter[] {
  return EXTERNAL_CONNECTOR_IDS.map((id) => EXTERNAL_PLATFORM_ADAPTERS[id])
}
