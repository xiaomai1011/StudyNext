import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

interface FormatModule {
  errorMessage: (error: unknown) => string
}

let errorMessage: FormatModule['errorMessage']

beforeAll(async () => {
  const modulePath = fileURLToPath(new URL('../../src/renderer/src/lib/format.ts', import.meta.url))
  const mod = (await import(modulePath)) as FormatModule
  errorMessage = mod.errorMessage
})

describe('errorMessage', () => {
  it('strips Electron IPC wrapper with UserFacingError prefix', () => {
    const err = new Error(
      "Error invoking remote method 'tasks:create': UserFacingError: 任务标题不能为空"
    )
    expect(errorMessage(err)).toBe('任务标题不能为空')
  })

  it('strips Electron IPC wrapper with plain Error prefix', () => {
    const err = new Error(
      "Error invoking remote method 'imports:snapshot': Error: 快照文件格式无效"
    )
    expect(errorMessage(err)).toBe('快照文件格式无效')
  })

  it('strips repeated and nested Error / <Name>Error prefixes after IPC wrapper', () => {
    expect(
      errorMessage(
        new Error(
          "Error invoking remote method 'tasks:update': Error: UserFacingError: 学习通任务不能在本地修改"
        )
      )
    ).toBe('学习通任务不能在本地修改')

    expect(
      errorMessage(
        new Error(
          "Error invoking remote method 'chaoxing:sync': UserFacingError: TypeError: Error: 同步失败：登录态已过期"
        )
      )
    ).toBe('同步失败：登录态已过期')

    expect(
      errorMessage(
        "Error: Error invoking remote method 'notes:update': Error: Error invoking remote method 'db:write': CustomError: 笔记保存失败"
      )
    ).toBe('笔记保存失败')
  })

  it('preserves colons in the underlying human-readable message', () => {
    const err = new Error(
      "Error invoking remote method 'tasks:create': Error: 参数无效: 截止时间格式错误"
    )
    expect(errorMessage(err)).toBe('参数无效: 截止时间格式错误')
  })

  it('preserves plain Error and string messages without IPC prefix', () => {
    expect(errorMessage(new Error('网络连接超时'))).toBe('网络连接超时')
    expect(errorMessage('导入失败，请检查文件编码')).toBe('导入失败，请检查文件编码')
  })

  it('falls back to default message for empty, null, undefined, or unknown values', () => {
    expect(errorMessage(null)).toBe('操作失败，请稍后重试')
    expect(errorMessage(undefined)).toBe('操作失败，请稍后重试')
    expect(errorMessage('')).toBe('操作失败，请稍后重试')
    expect(errorMessage('   ')).toBe('操作失败，请稍后重试')
    expect(errorMessage(new Error(''))).toBe('操作失败，请稍后重试')
    expect(errorMessage(new Error("Error invoking remote method 'tasks:create': Error:   "))).toBe(
      '操作失败，请稍后重试'
    )
    expect(errorMessage(42)).toBe('操作失败，请稍后重试')
    expect(errorMessage({ message: 'ignored' })).toBe('操作失败，请稍后重试')
  })
})
