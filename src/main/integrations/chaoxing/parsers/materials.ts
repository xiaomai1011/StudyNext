import {
  cleanOptional,
  decodeEntities,
  hashString,
  readAttribute,
  safeDecode,
  stripTags
} from './common'

export interface ChaoxingMaterialRecord {
  externalId: string
  name: string
  kind: 'folder' | 'file' | 'link'
  fileType: string | null
  size: string | null
  url: string | null
  sourceUrl: string | null
  /** 文件夹的平台 dataId（用于递归读取子目录），非文件夹为 null。 */
  folderDataId?: string | null
  /** 文件夹页面的 enc 访问签名（若平台提供），非文件夹为 null。 */
  folderEnc?: string | null
  /** 该条资料所在文件夹的完整路径，例如 `课件 / 第一章`；根目录为 null。 */
  folderPath?: string | null
  /** 直属父文件夹的 externalId；根目录资料为 null。 */
  parentExternalId?: string | null
  /** 文件在学习通文档服务的 objectId（用于 ananas 预览/下载）；缺失或非文件时为 undefined。 */
  objectId?: string | null
}

/**
 * 解析课程“资料”页的文件行。
 *
 * 每个条目是一个 ul.dataBody_td，属性给出 type/id/dataname：
 * - afolder 文件夹；url 外链；其余为文件（doc/docx/pdf/py…）。
 * 页面只返回当前层级，子文件夹内容需要再次进入；本函数不做递归请求。
 */
export function parseMaterialList(html: string): ChaoxingMaterialRecord[] {
  const records: ChaoxingMaterialRecord[] = []
  const seen = new Set<string>()
  const rowPattern = /<ul\b[^>]*class="[^"]*dataBody_td[^"]*"[^>]*>([\s\S]*?)<\/ul>/gi
  for (const match of html.matchAll(rowPattern)) {
    const openTag = match[0].slice(0, match[0].indexOf('>') + 1)
    const type = readAttribute(openTag, 'type') ?? 'file'
    if (type === 'tch-courseware') continue
    const id = readAttribute(openTag, 'id')
    const body = match[1] ?? ''
    const dataId = body.match(/toOpen\(\s*'[^']*'\s*,\s*'[^']*'\s*,\s*(\d+)/i)?.[1] ?? null
    const name =
      safeDecode(readAttribute(openTag, 'dataname') ?? '') ||
      decodeEntities(readAttribute(body, 'title') ?? '') ||
      decodeEntities(stripTags(body)).trim()
    if (!name) continue
    const onclickMatch = body.match(/toOpen\(([\s\S]*?)\)/i)
    const args = onclickMatch ? splitToOpenArgs(onclickMatch[1] ?? '') : []
    const remoteUrl = args.find((arg) => /^https?:\/\//i.test(arg)) ?? null
    // 同名文件很常见。缺少 dataId/id 时优先用稳定链接区分，避免把
    // 两个不同资料折叠成同一个 externalId 后静默覆盖。
    const externalId = dataId
      ? `material:${dataId}`
      : id
        ? `material:${id}`
        : remoteUrl
          ? `material:url:${hashString(remoteUrl)}`
          : `material:name:${hashString(name)}`
    if (seen.has(externalId)) continue
    seen.add(externalId)
    const kind: ChaoxingMaterialRecord['kind'] =
      type === 'afolder' ? 'folder' : type === 'url' ? 'link' : 'file'
    // 文件行可能把 objectId 放在 <ul objectId="..."> 属性上，旧页面只放在
    // toOpen(...) 的第 4/5 个参数里；两种来源都走同一套格式校验，避免把
    // URL、空串或过短 id 当成 objectId 写入资料记录。文件夹不需要 objectId。
    const objectId = kind === 'folder' ? null : readMaterialObjectId(openTag, args)
    const fileType =
      type === 'afolder' || type === 'url'
        ? type
        : (name.match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase() ?? type)
    const sizeMatch = body.match(/dataBody_size_stu[^>]*>([\s\S]*?)<\/(?:li|div)>/i)
    // 文件夹需要额外记录平台 dataId/enc，后续 fetchMaterials 才能安全地展开子目录。
    // 全部使用可选字段，不影响既有调用方与测试对基础字段的断言。
    const folderFields: Pick<ChaoxingMaterialRecord, 'folderDataId' | 'folderEnc'> | null =
      kind === 'folder'
        ? {
            folderDataId:
              cleanOptional(readAttribute(openTag, 'data-id')) ?? dataId ?? cleanOptional(id),
            folderEnc:
              cleanOptional(readAttribute(openTag, 'data-enc')) ??
              cleanOptional(readAttribute(openTag, 'enc')) ??
              cleanOptional(args[9])
          }
        : null
    records.push({
      externalId,
      name,
      kind,
      fileType,
      size: sizeMatch ? decodeEntities(stripTags(sizeMatch[1] ?? '')).trim() || null : null,
      url: kind === 'link' ? remoteUrl : null,
      sourceUrl: remoteUrl,
      ...(folderFields ?? {}),
      ...(objectId ? { objectId } : {})
    })
  }
  return records
}

const MATERIAL_OBJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{16,64}$/

/**
 * 解析资料文件行的 objectId：
 * 1. 优先 `<ul ... objectId="...">` 属性（属性名大小写不敏感）；
 * 2. 兼容旧页面 `toOpen(...)` 的第 4/5 个位置参数；
 * 3. 一律通过 16-64 位 `[A-Za-z0-9_-]` 校验，URL/空串/短 id 直接丢弃。
 * 文件夹行与缺失值统一返回 null，调用方据此省略该可选字段。
 */
function readMaterialObjectId(openTag: string, args: readonly string[]): string | null {
  const candidates = [readAttribute(openTag, 'objectid'), args[3], args[4]]
  for (const candidate of candidates) {
    const value = candidate?.trim() ?? ''
    if (!value || /^https?:\/\//i.test(value)) continue
    if (MATERIAL_OBJECT_ID_PATTERN.test(value)) return value
  }
  return null
}

/**
 * 按逗号拆分 toOpen(...) 的位置参数（保留数字与空参数）。
 * 旧实现只收集带引号的片段，导致 `args[9]`（enc）因前面的数字参数被跳过而错位。
 */
function splitToOpenArgs(value: string): string[] {
  const args: string[] = []
  let current = ''
  let inQuote = false
  for (const char of value) {
    if (char === "'") {
      inQuote = !inQuote
      continue
    }
    if (char === ',' && !inQuote) {
      args.push(safeDecode(current.trim()))
      current = ''
      continue
    }
    current += char
  }
  args.push(safeDecode(current.trim()))
  return args
}
