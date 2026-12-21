import { mapWithConcurrency } from '../concurrency'
import { mergeNodeJobStatusIntoChapters } from '../cookie-api'
import {
  detectLoginState,
  parseChapterList,
  parseKnowledgeCardResources,
  parseMaterialList,
  type ChaoxingChapterList,
  type ChaoxingMaterialRecord
} from '../parsers'
import { extractKnowledgeCardCount } from '../parsers/chapters'
import {
  buildChapterListUrl,
  buildMaterialFolderUrl,
  buildRootMaterialUrl,
  cancelledError,
  hasMaterialPagination,
  inferStudyPointKind,
  isBlockedResponse,
  looksLikeExplicitlyEmptyChapterPage,
  resolveBlockedChallengeUrl,
  looksLikeExplicitlyEmptyMaterialPage,
  throwIfCancelled
} from './helpers'
import type { AdapterRuntime } from './runtime'
import {
  CHAPTER_LIST_REFERER,
  ChaoxingAccessError,
  DETAIL_CONCURRENCY,
  DETAIL_GAP_MS,
  MATERIAL_FOLDER_LIST_URL,
  MAX_FOLDER_DEPTH,
  MAX_FOLDERS_PER_COURSE,
  ROOT_MATERIAL_LIST_REFERER,
  SUBFOLDER_CONCURRENCY,
  SUBFOLDER_GAP_MS,
  type ChaoxingCourseBundle,
  type ChaoxingCourseChapters,
  type ChaoxingMaterialsGroup,
  type ChaptersHttpResult,
  type PullContext,
  type RootMaterialsHttpResult
} from './types'

async function tryFetchChaptersViaCookieApi(
  runtime: AdapterRuntime,
  bundle: ChaoxingCourseBundle,
  ctx: PullContext
): Promise<ChaoxingChapterList | null> {
  try {
    const gearRes = await ctx.cookieApi.fetchChapterGear(bundle.clazzId, bundle.cpi, {
      signal: ctx.signal
    })
    // 401/403 说明该接口对本会话不可用；整轮同步不再重复尝试。
    if (gearRes.status === 401 || gearRes.status === 403) {
      ctx.chapterGearRejected.value = true
      return null
    }
    if (!gearRes.ok || !gearRes.value || gearRes.value.chapters.length === 0) return null
    let list = gearRes.value
    const nodeIds = list.chapters
      .flatMap((chapter) => chapter.sections.map((section) => section.chapterId))
      .filter((id): id is string => Boolean(id))
    // 任务点必须用本轮绑定到的 UID（不是上一轮、也不是别的账号）。
    const uid = ctx.uid
    if (uid && nodeIds.length > 0) {
      const statusRes = await ctx.cookieApi.fetchNodeJobStatusForCourse(
        {
          courseId: bundle.courseId,
          clazzId: bundle.clazzId,
          cpi: bundle.cpi,
          userId: uid
        },
        nodeIds,
        { signal: ctx.signal }
      )
      if (statusRes.ok && statusRes.value && statusRes.value.size > 0) {
        list = mergeNodeJobStatusIntoChapters(list, statusRes.value)
      }
    }
    return { ...list, sourceUrl: list.sourceUrl ?? bundle.sourceUrl }
  } catch (error) {
    if (runtime.isCancellation(error, ctx)) throw error
    return null
  }
}

/**
 * 章节纯 HTTP 快路径：直接命中 mooc2-ans 的课程目录页。
 * `courseid` 必须是小写（live 探测：camelCase `courseId` 直接 403），
 * 并复用课程页缓存的 `t` / `enc` / `openc`。
 */
async function fetchChaptersViaHttp(
  runtime: AdapterRuntime,
  bundle: ChaoxingCourseBundle,
  ctx: PullContext
): Promise<ChaptersHttpResult> {
  const url = buildChapterListUrl(bundle, ctx.coursePageTokens.get(bundle.externalId) ?? null)
  let response: { status: number; finalUrl: string; body: string }
  try {
    response = await runtime.requestLimited(ctx, {
      url,
      referer: CHAPTER_LIST_REFERER,
      accept: 'text/html,*/*;q=0.8'
    })
  } catch (error) {
    if (runtime.isCancellation(error, ctx)) throw error
    return { kind: 'none' }
  }
  if (isBlockedResponse(response)) {
    throw new ChaoxingAccessError(
      'BLOCKED',
      '学习通章节页返回安全验证页，请本人在 Portal 完成验证',
      resolveBlockedChallengeUrl(response, bundle.sourceUrl)
    )
  }
  if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
    throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
  }
  if (response.status === 401 || response.status === 403) {
    throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
  }
  if (response.status < 200 || response.status >= 400) return { kind: 'none' }
  const parsed = parseChapterList(response.body)
  if (parsed.chapters.length > 0) {
    return {
      kind: 'chapters',
      list: { ...parsed, sourceUrl: parsed.sourceUrl ?? response.finalUrl ?? url }
    }
  }
  if (looksLikeExplicitlyEmptyChapterPage(response.body)) return { kind: 'empty' }
  return { kind: 'none' }
}

export async function collectCourseChapters(
  runtime: AdapterRuntime,
  bundle: ChaoxingCourseBundle,
  scanResources: boolean,
  warnings: string[],
  ctx: PullContext
): Promise<ChaoxingCourseChapters | null> {
  let parsed: ChaoxingChapterList | null = null
  const httpResult = await fetchChaptersViaHttp(runtime, bundle, ctx)
  if (httpResult.kind === 'empty') return null
  if (httpResult.kind === 'chapters') parsed = httpResult.list

  if (!parsed && !ctx.chapterGearRejected.value) {
    parsed = await tryFetchChaptersViaCookieApi(runtime, bundle, ctx)
  }
  if (!parsed && runtime.chapterPageProvider) {
    const html = await runtime.runOnPortal(ctx, () =>
      runtime.chapterPageProvider!(bundle.sourceUrl, ctx.signal)
    )
    if (html) {
      const providerParsed = parseChapterList(html)
      if (providerParsed.chapters.length > 0) {
        parsed = providerParsed
      } else if (!looksLikeExplicitlyEmptyChapterPage(html)) {
        warnings.push(
          `章节 ${bundle.name}：未解析到章节条目，页面可能改版或需要安全验证，本次章节结果可能不完整`
        )
      }
    }
  }
  if (!parsed) return null

  // 平台任务点为 0 或未知时，chapter_item 只是目录节标题，不能当作学习点计入进度。
  const hasTaskPoints = parsed.total !== null && parsed.total > 0
  const failedSections: string[] = []
  const chapterEntries: ChaoxingCourseChapters['chapters'] = []
  for (let chapterIndex = 0; chapterIndex < parsed.chapters.length; chapterIndex += 1) {
    throwIfCancelled(ctx.signal)
    const chapter = parsed.chapters[chapterIndex]
    if (!chapter) continue
    const sectionResources = await fetchSectionResources(
      runtime,
      chapter.sections,
      bundle,
      scanResources,
      ctx,
      failedSections
    )
    const contentSections: ChaoxingCourseChapters['chapters'][number]['contentSections'] = []
    for (let sectionIndex = 0; sectionIndex < chapter.sections.length; sectionIndex += 1) {
      const section = chapter.sections[sectionIndex]
      if (!section) continue
      const sectionUrl =
        section.chapterId && parsed.enc
          ? `https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId=${encodeURIComponent(section.chapterId)}` +
            `&courseId=${encodeURIComponent(bundle.courseId)}&clazzid=${encodeURIComponent(bundle.clazzId)}` +
            `&cpi=${encodeURIComponent(bundle.cpi)}&enc=${encodeURIComponent(parsed.enc)}&mooc2=1&hidetype=0&fanyaVersion=0`
          : null
      contentSections.push({
        number: section.number,
        title: section.title,
        completed: section.completed,
        pendingCount: section.pendingCount,
        locked: section.locked,
        chapterId: section.chapterId,
        sourceUrl: sectionUrl,
        resources: sectionResources[sectionIndex] ?? []
      })
    }
    const sections = (hasTaskPoints ? chapter.sections : []).map((section, sectionIndex) => ({
      externalId: `${bundle.externalId}:sec:${section.number}`,
      title: section.title,
      sortOrder: sectionIndex,
      completed: section.completed,
      kind: inferStudyPointKind(section.title)
    }))
    const completed = sections.filter((section) => section.completed).length
    chapterEntries.push({
      externalId: `${bundle.externalId}:ch:${chapter.number}`,
      title: chapter.title,
      sortOrder: chapterIndex,
      progress: sections.length === 0 ? 0 : Math.round((completed / sections.length) * 100),
      contentSections,
      sections
    })
  }
  if (failedSections.length > 0) {
    warnings.push(
      `章节附件 ${bundle.name}：${failedSections.length} 个小节读取失败（${failedSections.slice(0, 5).join('、')}）`
    )
  }
  return {
    courseExternalId: bundle.externalId,
    sourceUrl: parsed.sourceUrl,
    done: parsed.done,
    total: parsed.total,
    chapters: chapterEntries
  }
}

/** 小节附件读取：有界并发（3），顺序与 sections 对齐，结果顺序完全确定。 */
async function fetchSectionResources(
  runtime: AdapterRuntime,
  sections: ChaoxingChapterList['chapters'][number]['sections'],
  bundle: ChaoxingCourseBundle,
  enabled: boolean,
  ctx: PullContext,
  failedSections: string[]
): Promise<
  Array<
    Array<{
      name: string
      size: string | null
      type: string | null
      url: string | null
      objectId: string | null
    }>
  >
> {
  const results: Array<
    Array<{
      name: string
      size: string | null
      type: string | null
      url: string | null
      objectId: string | null
    }>
  > = sections.map(() => [])
  if (!enabled) return results
  const indices: number[] = []
  for (let index = 0; index < sections.length; index += 1) {
    if (sections[index]?.chapterId) indices.push(index)
  }
  if (indices.length === 0) return results
  const fetched = await mapWithConcurrency(
    indices,
    DETAIL_CONCURRENCY,
    async (index) => {
      const section = sections[index]!
      const resources = new Map<string, ReturnType<typeof parseKnowledgeCardResources>[number]>()
      let failed = false
      let count = 1
      for (let num = 0; num < count; num += 1) {
        try {
          const knowledgeUrl =
            `https://mooc1.chaoxing.com/mooc-ans/knowledge/cards?clazzid=${encodeURIComponent(bundle.clazzId)}` +
            `&courseid=${encodeURIComponent(bundle.courseId)}&knowledgeid=${encodeURIComponent(section.chapterId!)}` +
            `&num=${num}&ut=s&cpi=${encodeURIComponent(bundle.cpi)}&mooc2=1&isMicroCourse=false&editorPreview=0`
          const response = await runtime.requestLimited(ctx, {
            url: knowledgeUrl,
            method: 'GET',
            referer: bundle.sourceUrl
          })
          if (
            response.status >= 400 ||
            isBlockedResponse(response) ||
            detectLoginState(response.finalUrl, response.body).state === 'logged_out'
          ) {
            failed = true
          } else {
            if (num === 0) count = extractKnowledgeCardCount(response.body)
            for (const resource of parseKnowledgeCardResources(response.body)) {
              const key = `${resource.objectId ?? ''}|${resource.name}`
              if (!resources.has(key)) resources.set(key, resource)
            }
          }
        } catch (error) {
          if (runtime.isCancellation(error, ctx)) throw error
          failed = true
        }
        await runtime.abortableGap(DETAIL_GAP_MS, ctx)
      }
      return { index, resources: [...resources.values()], failed, number: section.number }
    },
    {
      signal: ctx.signal,
      onAbortError: cancelledError,
      onError: (error) => runtime.abortOnFatal(ctx, error)
    }
  )
  for (const entry of fetched) {
    results[entry.index] = entry.resources
    if (entry.failed) failedSections.push(entry.number)
  }
  return results
}

export async function collectCourseMaterials(
  runtime: AdapterRuntime,
  bundle: ChaoxingCourseBundle,
  warnings: string[],
  ctx: PullContext
): Promise<ChaoxingMaterialsGroup | null> {
  const httpResult = await fetchRootMaterialsViaHttp(runtime, bundle, ctx)
  if (httpResult.kind === 'empty') return null
  let rootItems: ChaoxingMaterialRecord[] | null =
    httpResult.kind === 'items' ? httpResult.items : null
  let sawPageContent = httpResult.kind === 'items'
  // 根目录只有一页时纯 HTTP 结果就是完整列表；一旦检测到分页控件，
  // 说明纯 HTTP 只拿到第一页，绝不能把截断结果当成完整资料写回。
  const paginated = httpResult.kind === 'items' && httpResult.paginated
  if (paginated) {
    if (!runtime.materialPageProvider) {
      warnings.push(
        `资料 ${bundle.name}：根目录存在分页且无法读取后续页，已保留本地已有资料，本次资料结果可能不完整`
      )
      return null
    }
    const html = await runtime.runOnPortal(ctx, () =>
      runtime.materialPageProvider!(bundle.sourceUrl, ctx.signal)
    )
    if (!html || parseMaterialList(html).length === 0) {
      warnings.push(`资料 ${bundle.name}：根目录存在分页，但完整页码读取失败，已保留本地已有资料`)
      return null
    }
    if (html.includes('data-studynext-materials-truncated="1"')) {
      warnings.push(`资料 ${bundle.name}：资料页数超过单次读取上限，已保留本地已有资料，避免覆盖`)
      return null
    }
    rootItems = parseMaterialList(html)
    sawPageContent = true
  } else if (rootItems === null && runtime.materialPageProvider) {
    const html = await runtime.runOnPortal(ctx, () =>
      runtime.materialPageProvider!(bundle.sourceUrl, ctx.signal)
    )
    if (html) {
      if (html.trim().length > 0) sawPageContent = true
      const providerItems = parseMaterialList(html)
      if (providerItems.length > 0) rootItems = providerItems
    }
  }
  if (!rootItems || rootItems.length === 0) {
    if (sawPageContent) {
      warnings.push(
        `资料 ${bundle.name}：未解析到资料条目，页面可能改版或需要安全验证，本次资料结果可能不完整`
      )
    }
    return null
  }
  const collected = await collectMaterialsWithFolders(runtime, bundle, rootItems, warnings, ctx)
  if (collected.items.length === 0) return null
  return {
    courseExternalId: bundle.externalId,
    items: collected.items.map((item) => ({
      ...item,
      sourceUrl: item.sourceUrl ?? bundle.sourceUrl
    })),
    ...(collected.incomplete ? { incomplete: true } : {})
  }
}

/**
 * 资料根目录纯 HTTP 快路径：`stu-datalist?dataId=0`（与官方资料页一致）。
 * 命中分页/明确为空/请求失败时返回不同 kind，由调用方决定是否回退 Portal 视图。
 */
async function fetchRootMaterialsViaHttp(
  runtime: AdapterRuntime,
  bundle: ChaoxingCourseBundle,
  ctx: PullContext
): Promise<RootMaterialsHttpResult> {
  const url = buildRootMaterialUrl(bundle, ctx.coursePageTokens.get(bundle.externalId)?.enc ?? null)
  let response: { status: number; finalUrl: string; body: string }
  try {
    response = await runtime.requestLimited(ctx, {
      url,
      referer: ROOT_MATERIAL_LIST_REFERER,
      accept: 'text/html,*/*;q=0.8'
    })
  } catch (error) {
    if (runtime.isCancellation(error, ctx)) throw error
    return { kind: 'none' }
  }
  if (isBlockedResponse(response)) {
    throw new ChaoxingAccessError(
      'BLOCKED',
      '学习通资料页返回安全验证页，请本人在 Portal 完成验证',
      resolveBlockedChallengeUrl(response, bundle.sourceUrl)
    )
  }
  if (detectLoginState(response.finalUrl, response.body).state === 'logged_out') {
    throw new ChaoxingAccessError('NOT_LOGGED_IN', '学习通登录态已失效，请重新登录')
  }
  if (response.status === 401 || response.status === 403) {
    throw new ChaoxingAccessError('EXPIRED', '登录态可能已过期，请重新登录')
  }
  if (response.status < 200 || response.status >= 400) return { kind: 'none' }
  const items = parseMaterialList(response.body)
  if (items.length === 0) {
    return looksLikeExplicitlyEmptyMaterialPage(response.body)
      ? { kind: 'empty' }
      : { kind: 'none' }
  }
  return {
    kind: 'items',
    items,
    paginated: hasMaterialPagination(response.body, items.length)
  }
}

/**
 * 在根资料列表基础上安全展开子文件夹：
 * - 最多 `MAX_FOLDERS_PER_COURSE` 个文件夹、`MAX_FOLDER_DEPTH` 层；
 * - `visited` 去重避免循环引用；
 * - 单波最多并发 `SUBFOLDER_CONCURRENCY` 个目录，但追加顺序严格按波次确定；
 * - 单个子文件夹失败只记录警告，不丢弃已经读到的父级资料；
 * - 截断/失败都会写入中文警告，避免把“部分读取”误当成“资料为空”。
 */
async function collectMaterialsWithFolders(
  runtime: AdapterRuntime,
  bundle: ChaoxingCourseBundle,
  rootItems: ChaoxingMaterialRecord[],
  warnings: string[],
  ctx: PullContext
): Promise<{ items: ChaoxingMaterialRecord[]; incomplete: boolean }> {
  const collected: ChaoxingMaterialRecord[] = []
  const seenExternalIds = new Set<string>()
  const visitedFolders = new Set<string>()
  const queue: Array<{ record: ChaoxingMaterialRecord; depth: number; parentPath: string }> = []
  let processedFolders = 0
  let hitFolderCap = false
  let warnedDepth = false
  let warnedCycle = false
  let warnedMissingId = false
  // 任何“没读全”的情况都必须让本组资料标记为不完整，持久层才不会用它
  // 覆盖本地更完整的列表。
  let incomplete = false

  const addRecord = (record: ChaoxingMaterialRecord): void => {
    if (seenExternalIds.has(record.externalId)) return
    seenExternalIds.add(record.externalId)
    collected.push(record)
  }

  for (const item of rootItems) {
    addRecord(item)
    if (item.kind !== 'folder') continue
    if (!item.folderDataId) {
      incomplete = true
      if (!warnedMissingId) {
        warnedMissingId = true
        warnings.push(
          `资料 ${bundle.name}：部分文件夹缺少平台 dataId，未能展开，子目录资料可能不完整`
        )
      }
      continue
    }
    queue.push({ record: item, depth: 1, parentPath: '' })
  }

  while (queue.length > 0) {
    throwIfCancelled(ctx.signal)
    if (processedFolders >= MAX_FOLDERS_PER_COURSE) {
      hitFolderCap = true
      incomplete = true
      break
    }
    // 先按固定顺序组建一批目录（去重、限流都在这一步完成），
    // 再并发请求整批，最后按这批的原始顺序追加结果。
    const wave: Array<{ record: ChaoxingMaterialRecord; depth: number; parentPath: string }> = []
    const waveLimit = Math.min(
      SUBFOLDER_CONCURRENCY,
      MAX_FOLDERS_PER_COURSE - processedFolders,
      queue.length
    )
    while (wave.length < waveLimit && queue.length > 0) {
      const entry = queue.shift()
      if (!entry) break
      const folder = entry.record
      const folderKey = folder.folderDataId ?? folder.externalId
      if (visitedFolders.has(folderKey)) {
        if (!warnedCycle) {
          warnedCycle = true
          warnings.push(
            `资料 ${bundle.name}：检测到重复/循环引用的子文件夹，已跳过后续重复目录，避免重复请求`
          )
        }
        continue
      }
      visitedFolders.add(folderKey)
      processedFolders += 1
      wave.push(entry)
    }
    if (wave.length === 0) continue

    const fetched = await runtime.settleConcurrent(
      wave.map((entry) => async () => {
        const folder = entry.record
        const folderPath = entry.parentPath ? `${entry.parentPath} / ${folder.name}` : folder.name
        try {
          const response = await runtime.get(
            ctx,
            buildMaterialFolderUrl(bundle, folder),
            MATERIAL_FOLDER_LIST_URL
          )
          return {
            entry,
            folderPath,
            children: parseMaterialList(response.body),
            error: null as string | null
          }
        } catch (error) {
          if (runtime.isFatal(error, ctx)) throw error
          return {
            entry,
            folderPath,
            children: [] as ChaoxingMaterialRecord[],
            error: error instanceof Error ? error.message : '请求失败'
          }
        }
      }),
      ctx
    )

    for (const result of fetched) {
      const { entry, folderPath } = result
      if (result.error !== null) {
        incomplete = true
        warnings.push(
          `资料 ${bundle.name}：子文件夹「${folderPath}」读取失败（${result.error}），该目录内容可能不完整`
        )
        continue
      }
      for (const child of result.children) {
        if (seenExternalIds.has(child.externalId)) continue
        seenExternalIds.add(child.externalId)
        collected.push({
          ...child,
          folderPath,
          parentExternalId: entry.record.externalId
        })
        if (child.kind !== 'folder') continue
        if (!child.folderDataId) {
          incomplete = true
          if (!warnedMissingId) {
            warnedMissingId = true
            warnings.push(
              `资料 ${bundle.name}：部分文件夹缺少平台 dataId，未能展开，子目录资料可能不完整`
            )
          }
          continue
        }
        if (entry.depth + 1 > MAX_FOLDER_DEPTH) {
          incomplete = true
          if (!warnedDepth) {
            warnedDepth = true
            warnings.push(
              `资料 ${bundle.name}：文件夹层级超过 ${MAX_FOLDER_DEPTH} 层，更深层资料未展开，列表可能不完整`
            )
          }
          continue
        }
        if (visitedFolders.has(child.folderDataId)) {
          if (!warnedCycle) {
            warnedCycle = true
            warnings.push(
              `资料 ${bundle.name}：检测到重复/循环引用的子文件夹，已跳过后续重复目录，避免重复请求`
            )
          }
          continue
        }
        queue.push({ record: child, depth: entry.depth + 1, parentPath: folderPath })
      }
    }
    if (queue.length > 0) await runtime.abortableGap(SUBFOLDER_GAP_MS, ctx)
  }

  if (hitFolderCap) {
    warnings.push(
      `资料 ${bundle.name}：仅展开前 ${MAX_FOLDERS_PER_COURSE} 个子文件夹，其余目录未读取，资料列表可能不完整`
    )
  }

  return { items: collected, incomplete }
}
