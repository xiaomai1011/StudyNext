export function isIsolatedRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.STUDYNEXT_TEST_BACKGROUND === '1' || Boolean(env.STUDYNEXT_DATA_DIR?.trim())
}

export function shouldMutateHostOsIntegrations(options: {
  isPackaged: boolean
  env?: NodeJS.ProcessEnv
}): boolean {
  return options.isPackaged && !isIsolatedRuntime(options.env)
}

export function shouldRegisterProtocolHandler(env?: NodeJS.ProcessEnv): boolean {
  return !isIsolatedRuntime(env)
}
