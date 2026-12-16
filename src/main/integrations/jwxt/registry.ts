import { JWXT_ADAPTER_CATALOG } from '@shared/jwxt-contract'
import { detectJwxtAdapterHintFromPath } from '@shared/jwxt-url'
import type { JwxtAdapterKind } from '@shared/types'
import type { JwxtAdapter } from './adapter'
import { eamsAdapter } from './adapters/eams'
import { kingosoftAdapter } from './adapters/kingosoft'
import { qzdataAdapter } from './adapters/qzdata'
import { zfsoftAdapter } from './adapters/zfsoft'

export interface JwxtAdapterRegistration {
  kind: JwxtAdapterKind
  displayName: string
  supportsAutoSync: boolean
  adapter: JwxtAdapter | null
  detectUrl?: (url: URL) => boolean
  defaultLoginPath?: string
  defaultHomePath?: string
}

const BUILT_IN_JWXT_ADAPTER_ORDER: readonly JwxtAdapterKind[] = [
  'zfsoft',
  'qzdata',
  'kingosoft',
  'eams',
  'generic'
]

const BUILT_IN_JWXT_ADAPTER_PATHS: Readonly<
  Record<JwxtAdapterKind, { loginPath: string; homePath: string }>
> = {
  zfsoft: { loginPath: '/xtgl/login_slogin.html', homePath: '/xtgl/index_initMenu.html' },
  qzdata: { loginPath: '', homePath: '/framework/xsMain.jsp' },
  kingosoft: { loginPath: '/_data/login_home.aspx', homePath: '/MAINFRM.aspx' },
  eams: { loginPath: '/login.action', homePath: '/homeExt.action' },
  generic: { loginPath: '', homePath: '' }
}

const BUILT_IN_ADAPTERS: Readonly<Record<Exclude<JwxtAdapterKind, 'generic'>, JwxtAdapter>> = {
  zfsoft: zfsoftAdapter,
  qzdata: qzdataAdapter,
  kingosoft: kingosoftAdapter,
  eams: eamsAdapter
}

const BUILT_IN_JWXT_ADAPTERS: readonly JwxtAdapterRegistration[] = BUILT_IN_JWXT_ADAPTER_ORDER.map(
  (kind) => {
    const descriptor = JWXT_ADAPTER_CATALOG[kind]
    const paths = BUILT_IN_JWXT_ADAPTER_PATHS[kind]
    return {
      kind,
      displayName: descriptor.displayName,
      supportsAutoSync: descriptor.supportsAutoSync,
      adapter: kind === 'generic' ? null : BUILT_IN_ADAPTERS[kind],
      detectUrl: (url: URL) => detectJwxtAdapterHintFromPath(url.pathname) === kind,
      defaultLoginPath: paths.loginPath,
      defaultHomePath: paths.homePath
    }
  }
)

export interface JwxtAdapterRegistry {
  register(registration: JwxtAdapterRegistration): void
  get(kind: JwxtAdapterKind): JwxtAdapterRegistration | null
  getJwxtAdapterRegistration(kind: JwxtAdapterKind): JwxtAdapterRegistration | null
  resolveAutoSyncAdapter(kind: JwxtAdapterKind): JwxtAdapter | null
  resolveAutoSyncJwxtAdapter(kind: JwxtAdapterKind): JwxtAdapter | null
  supportsAutoSync(kind: JwxtAdapterKind): boolean
  supportsJwxtAutoSync(kind: JwxtAdapterKind): boolean
  list(): JwxtAdapterRegistration[]
  listJwxtAdapters(): JwxtAdapterRegistration[]
}

export function createJwxtAdapterRegistry(
  initial?: readonly JwxtAdapterRegistration[]
): JwxtAdapterRegistry {
  const registrations = new Map<JwxtAdapterKind, JwxtAdapterRegistration>()
  for (const registration of [...BUILT_IN_JWXT_ADAPTERS, ...(initial ?? [])]) {
    registrations.set(registration.kind, { ...registration })
  }

  const get = (kind: JwxtAdapterKind): JwxtAdapterRegistration | null =>
    registrations.get(kind) ?? null

  const resolveAutoSync = (kind: JwxtAdapterKind): JwxtAdapter | null => {
    const registration = get(kind)
    if (!registration?.supportsAutoSync) return null
    return registration.adapter
  }

  const supportsAutoSync = (kind: JwxtAdapterKind): boolean => {
    const registration = get(kind)
    return Boolean(registration?.supportsAutoSync && registration.adapter)
  }

  const list = (): JwxtAdapterRegistration[] => [...registrations.values()]

  return {
    register(registration: JwxtAdapterRegistration): void {
      registrations.set(registration.kind, { ...registration })
    },
    get,
    getJwxtAdapterRegistration: get,
    resolveAutoSyncAdapter: resolveAutoSync,
    resolveAutoSyncJwxtAdapter: resolveAutoSync,
    supportsAutoSync,
    supportsJwxtAutoSync: supportsAutoSync,
    list,
    listJwxtAdapters: list
  }
}

const globalRegistry = createJwxtAdapterRegistry()

export function getJwxtAdapterRegistration(kind: JwxtAdapterKind): JwxtAdapterRegistration | null {
  return globalRegistry.getJwxtAdapterRegistration(kind)
}

export function getJwxtAdapterPaths(kind: JwxtAdapterKind): {
  loginPath: string
  homePath: string
} {
  const paths = BUILT_IN_JWXT_ADAPTER_PATHS[kind] ?? BUILT_IN_JWXT_ADAPTER_PATHS.generic
  return { loginPath: paths.loginPath, homePath: paths.homePath }
}

export function resolveAutoSyncJwxtAdapter(kind: JwxtAdapterKind): JwxtAdapter | null {
  return globalRegistry.resolveAutoSyncJwxtAdapter(kind)
}

export function supportsJwxtAutoSync(kind: JwxtAdapterKind): boolean {
  return globalRegistry.supportsJwxtAutoSync(kind)
}

export function listJwxtAdapters(): JwxtAdapterRegistration[] {
  return globalRegistry.listJwxtAdapters()
}
