import { describe, expect, it } from 'vitest'
import {
  buildAnanasStatusUrl,
  buildChapterGearUrl,
  buildCourseDetailStdUrl,
  buildCourseMessagesUrl,
  buildKnowledgeNodeUrl,
  buildMobileExamListUrl,
  buildMobileWorkListUrl,
  buildNodeJobStatusForm,
  buildNodeJobStatusUrl,
  buildScoreWeightsUrl,
  buildSelfScoreDetailUrl,
  buildSemesterListUrl,
  buildStudyInfoUrl,
  buildTaskStatusUrl,
  buildWorkExamRedpointUrl,
  ChaoxingCookieApiClient,
  mergeCourseScoreOverview,
  mergeNodeJobStatusIntoChapters,
  parseAnanasPdfStatus,
  parseChapterGearJson,
  parseCourseDetailStdJson,
  parseCourseMessagesJson,
  parseMobileExamListHtml,
  parseMobileWorkListHtml,
  parseNodeJobStatusJson,
  parseScoreWeightsJson,
  parseSelfScoreDetailJson,
  parseSemesterListJson,
  parseTaskStatusJson,
  parseWorkExamRedpointJson
} from '../../src/main/integrations/chaoxing/cookie-api'
import type {
  ChaoxingCookieHttpResponse,
  ChaoxingCookieRequestOptions,
  ChaoxingCookieTransport
} from '../../src/main/integrations/chaoxing/cookie-api'

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const nestedGearPayload = {
  data: [
    {
      course: {
        data: [
          {
            knowledge: {
              data: [
                {
                  id: '101',
                  name: '第一章 导论',
                  layer: 1,
                  indexorder: '1',
                  openlock: '1',
                  jobcount: 2,
                  jobUnfinishedCount: 0
                },
                {
                  id: '102',
                  name: '1.1 课程介绍',
                  layer: 2,
                  indexorder: '1.1',
                  openlock: '1',
                  jobcount: 3,
                  jobUnfinishedCount: 1
                },
                {
                  id: '103',
                  name: '1.2 参考资料',
                  layer: 2,
                  indexorder: '1.2',
                  openlock: '0'
                },
                {
                  id: '201',
                  name: '第二章 方法',
                  layer: 1,
                  indexorder: '2',
                  jobcount: 1,
                  jobUnfinishedCount: 1
                },
                {
                  id: '202',
                  name: '2.1 实验',
                  layer: 2,
                  indexorder: '2.1',
                  jobcount: 1,
                  jobUnfinishedCount: 1
                }
              ]
            }
          }
        ]
      }
    }
  ]
}

const weightsPayload = {
  data: {
    totalScore: 87.5,
    fullScore: 100,
    list: [
      { name: '作业', weight: 0.3, myScore: 26, totalScore: 30 },
      { title: '考试', proportion: '40%', score: '32', fullScore: '40' },
      { name: '签到', weight: 30, score: '--', fullScore: 30 }
    ]
  }
}

function jsonResponse(body: unknown, status = 200): ChaoxingCookieHttpResponse {
  return {
    ok: status < 400,
    status,
    url: 'https://mooc1-api.chaoxing.com/',
    body: JSON.stringify(body)
  }
}

function htmlResponse(body: string, status = 200): ChaoxingCookieHttpResponse {
  return { ok: status < 400, status, url: 'https://mooc1.chaoxing.com/', body }
}

class FakeTransport implements ChaoxingCookieTransport {
  readonly calls: Array<{
    url: string
    form?: Record<string, string>
    options?: ChaoxingCookieRequestOptions
  }> = []

  constructor(
    private readonly handler: (
      call: {
        url: string
        form?: Record<string, string>
        options?: ChaoxingCookieRequestOptions
      },
      index: number
    ) => ChaoxingCookieHttpResponse | Promise<ChaoxingCookieHttpResponse>
  ) {}

  async get(
    url: string,
    options?: ChaoxingCookieRequestOptions
  ): Promise<ChaoxingCookieHttpResponse> {
    const call = options ? { url, options } : { url }
    this.calls.push(call)
    return this.handler(call, this.calls.length - 1)
  }

  async postForm(
    url: string,
    form: Record<string, string>,
    options?: ChaoxingCookieRequestOptions
  ): Promise<ChaoxingCookieHttpResponse> {
    const call = options ? { url, form, options } : { url, form }
    this.calls.push(call)
    return this.handler(call, this.calls.length - 1)
  }
}

function clientWith(response: ChaoxingCookieHttpResponse): ChaoxingCookieApiClient {
  return new ChaoxingCookieApiClient(new FakeTransport(() => response), { requestGapMs: 0 })
}

// ---------------------------------------------------------------------------
// 1. 章节 JSON 与任务点状态
// ---------------------------------------------------------------------------

describe('chapter gear JSON', () => {
  it('maps nested course.knowledge layers into chapters and sections', () => {
    const parsed = parseChapterGearJson(nestedGearPayload)
    expect(parsed).not.toBeNull()
    expect(parsed?.chapters).toHaveLength(2)
    expect(parsed?.chapters[0]?.title).toBe('第一章 导论')
    expect(parsed?.chapters[0]?.number).toBe('1')
    expect(parsed?.chapters[0]?.sections.map((section) => section.title)).toEqual([
      '1.1 课程介绍',
      '1.2 参考资料'
    ])
    expect(parsed?.chapters[0]?.sections[1]?.locked).toBe(true)
    expect(parsed?.chapters[0]?.sections[0]?.pendingCount).toBe(1)
    expect(parsed?.chapters[0]?.sections[0]?.chapterId).toBe('102')
    // 103 没有 jobcount，无法确认总数，因此不能汇总 done/total。
    expect(parsed?.total).toBeNull()
    expect(parsed?.done).toBe(0)
  })

  it('only reports totals when every node exposes a real count', () => {
    const payload = {
      data: [
        {
          knowledge: {
            data: [
              { id: '1', name: '章', layer: 1, indexorder: '1' },
              { id: '11', name: '节一', layer: 2, jobcount: 3, jobUnfinishedCount: 1 },
              { id: '12', name: '节二', layer: 2, jobcount: 2, jobUnfinishedCount: 0 }
            ]
          }
        }
      ]
    }
    const parsed = parseChapterGearJson(payload)
    expect(parsed?.total).toBe(5)
    expect(parsed?.done).toBe(4)
    expect(parsed?.chapters[0]?.sections[1]?.completed).toBe(true)
  })

  it('handles flattened knowledge arrays', () => {
    const parsed = parseChapterGearJson({
      data: [
        { id: '11', name: '节点 A', indexorder: '1' },
        { id: '12', name: '节点 B', indexorder: '2' }
      ]
    })
    expect(parsed?.chapters).toHaveLength(1)
    expect(parsed?.chapters[0]?.sections).toHaveLength(2)
    expect(parsed?.chapters[0]?.sections[0]?.number).toBe('1')
  })

  it('returns null for unrecognized or WAF payloads', () => {
    expect(parseChapterGearJson({ result: 1 })).toBeNull()
    expect(parseChapterGearJson(null)).toBeNull()
    expect(parseChapterGearJson('<html>安全验证</html>')).toBeNull()
  })
})

describe('node job status', () => {
  it('parses array payloads with mixed field names', () => {
    const statuses = parseNodeJobStatusJson({
      data: [
        { nodeid: '102', unfinishedCount: 1, totalCount: 3 },
        { nodeid: '103', unfinished: '0', jobcount: '2' },
        { nodeid: '', unfinishedCount: 4 }
      ]
    })
    expect(statuses.get('102')).toEqual({
      unfinishedCount: 1,
      totalCount: 3,
      completed: false
    })
    expect(statuses.get('103')).toEqual({
      unfinishedCount: 0,
      totalCount: 2,
      completed: true
    })
    expect(statuses.size).toBe(2)
  })

  it('parses object keyed payloads and keeps unknown totals honest', () => {
    const statuses = parseNodeJobStatusJson({
      data: {
        '102': { unfinished: 1, total: 3 },
        '103': 0
      }
    })
    expect(statuses.get('102')).toEqual({
      unfinishedCount: 1,
      totalCount: 3,
      completed: false
    })
    // 只给了“0 个未完成”，没有总数，不能判定为已完成。
    expect(statuses.get('103')).toEqual({
      unfinishedCount: 0,
      totalCount: null,
      completed: false
    })
  })

  it('returns an empty map for malformed payloads', () => {
    expect(parseNodeJobStatusJson({ data: { foo: {} } }).size).toBe(0)
    expect(parseNodeJobStatusJson('nope').size).toBe(0)
    expect(parseNodeJobStatusJson(null).size).toBe(0)
  })

  it('merges real platform counts without inventing progress', () => {
    const list = parseChapterGearJson(nestedGearPayload)
    expect(list).not.toBeNull()
    if (!list) return
    const merged = mergeNodeJobStatusIntoChapters(
      list,
      new Map([
        ['102', { unfinishedCount: 1, totalCount: 3, completed: false }],
        ['103', { unfinishedCount: 0, totalCount: 2, completed: true }],
        ['202', { unfinishedCount: 1, totalCount: 1, completed: false }]
      ])
    )
    expect(merged.chapters[0]?.sections[0]?.pendingCount).toBe(1)
    expect(merged.chapters[0]?.sections[1]?.completed).toBe(true)
    expect(merged.total).toBe(6)
    expect(merged.done).toBe(4)

    const partial = mergeNodeJobStatusIntoChapters(
      list,
      new Map([['102', { unfinishedCount: 0, totalCount: null, completed: false }]])
    )
    // 不是所有节都有状态：保留原 total（null），不把 0 当总进度。
    expect(partial.total).toBeNull()
    expect(partial.done).toBe(0)
    expect(partial.chapters[0]?.sections[0]?.pendingCount).toBe(0)
  })

  it('returns the original list when the status map is empty', () => {
    const list = parseChapterGearJson(nestedGearPayload)
    if (!list) throw new Error('fixture should parse')
    expect(mergeNodeJobStatusIntoChapters(list, new Map())).toBe(list)
  })
})

// ---------------------------------------------------------------------------
// 2. 文档 / PDF 直链
// ---------------------------------------------------------------------------

describe('ananas document status', () => {
  it('builds URLs only for valid object ids', () => {
    expect(buildAnanasStatusUrl('abcd1234')).toBe(
      'https://mooc1.chaoxing.com/ananas/status/abcd1234'
    )
    expect(buildAnanasStatusUrl('short')).toBeNull()
    expect(buildAnanasStatusUrl('bad id with spaces')).toBeNull()
    expect(buildAnanasStatusUrl('../etc/passwd')).toBeNull()
  })

  it('parses success payloads and keeps only HTTPS links', () => {
    const parsed = parseAnanasPdfStatus({
      objectid: 'abcd1234',
      status: 'success',
      pdf: 'https://p.ananas.chaoxing.com/star3/origin/a.pdf',
      download: 'http://p.ananas.chaoxing.com/star3/origin/a.docx',
      filename: '课件.pdf',
      pages: '12',
      size: 2048
    })
    expect(parsed).toEqual({
      objectId: 'abcd1234',
      filename: '课件.pdf',
      status: 'success',
      pdfUrl: 'https://p.ananas.chaoxing.com/star3/origin/a.pdf',
      downloadUrl: null,
      pageCount: 12,
      sizeBytes: 2048
    })
  })

  it('rejects javascript, credentials and off-allowlist links', () => {
    const parsed = parseAnanasPdfStatus({
      objectid: 'abcd1234',
      status: 'success',
      pdf: 'javascript:alert(1)',
      download: 'https://user:pass@p.ananas.chaoxing.com/a.pdf',
      src: 'https://evil.example.com/a.pdf'
    })
    expect(parsed?.pdfUrl).toBeNull()
    expect(parsed?.downloadUrl).toBeNull()

    const cldisk = parseAnanasPdfStatus({
      objectid: 'abcd1234',
      status: 'success',
      pdf: 'https://s3.cldisk.com/sv-w7/doc/abc/a.pdf',
      download: 'https://evil-cldisk.com/a.pdf',
      pagenum: 16
    })
    expect(cldisk?.pdfUrl).toBe('https://s3.cldisk.com/sv-w7/doc/abc/a.pdf')
    expect(cldisk?.downloadUrl).toBeNull()
    expect(cldisk?.pageCount).toBe(16)

    const restrictedCldisk = parseAnanasPdfStatus({
      objectid: 'abcd1234',
      status: 'success',
      pdf: 'https://s3.cldisk.com:8443/a.pdf',
      download: 'https://cldisk.com/a.pdf'
    })
    expect(restrictedCldisk?.pdfUrl).toBeNull()
    expect(restrictedCldisk?.downloadUrl).toBeNull()
  })

  it('maps converting and failed states', () => {
    expect(parseAnanasPdfStatus({ objectid: 'abcd1234', status: 'processing' })?.status).toBe(
      'converting'
    )
    expect(parseAnanasPdfStatus({ objectid: 'abcd1234', status: 'error' })?.status).toBe('failed')
    expect(parseAnanasPdfStatus({ status: 'success' }, 'abcd1234')?.status).toBe('success')
    expect(parseAnanasPdfStatus({ status: 'success' })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 3. 成绩权重与总览
// ---------------------------------------------------------------------------

describe('course score parsing', () => {
  it('parses weight rows with varied field names', () => {
    const payload = parseScoreWeightsJson(weightsPayload)
    expect(payload).not.toBeNull()
    expect(payload?.overallScore).toBe(87.5)
    expect(payload?.maxScore).toBe(100)
    expect(payload?.weights).toHaveLength(3)
    expect(payload?.weights[0]).toEqual({
      key: 'weight:作业',
      label: '作业',
      weightPercent: 30,
      earnedScore: 26,
      fullScore: 30,
      detail: null
    })
    expect(payload?.weights[1]?.weightPercent).toBe(40)
    expect(payload?.weights[2]?.earnedScore).toBeNull()
  })

  it('returns null when nothing recognizable is present', () => {
    expect(parseScoreWeightsJson({ data: { foo: 'bar' } })).toBeNull()
    expect(parseScoreWeightsJson('<html>登录</html>')).toBeNull()
  })

  it('parses course detail score and progress', () => {
    expect(
      parseCourseDetailStdJson({ data: { score: '85.5', fullScore: 100, progress: '62' } })
    ).toEqual({ overallScore: 85.5, maxScore: 100, progressPercent: 62 })
    expect(parseCourseDetailStdJson({ data: { progress: 0.45 } })).toEqual({
      overallScore: null,
      maxScore: null,
      progressPercent: 45
    })
    expect(parseCourseDetailStdJson({ data: {} })).toBeNull()
  })

  it('parses self score detail through the same honest mapping', () => {
    const payload = parseSelfScoreDetailJson({
      data: {
        score: 78,
        list: [{ name: '作业', proportion: 50, score: 40, fullScore: 50 }]
      }
    })
    expect(payload?.overallScore).toBe(78)
    expect(payload?.weights[0]?.weightPercent).toBe(50)
  })

  it('merges into an ok overview only when all parts are real', () => {
    const overview = mergeCourseScoreOverview({
      courseKey: '200003001:100003001',
      checkedAt: '2026-11-26T04:00:00.000Z',
      weights: parseScoreWeightsJson(weightsPayload),
      detail: parseCourseDetailStdJson({ data: { score: 87.5, fullScore: 100, progress: 62 } })
    })
    expect(overview.availability).toBe('ok')
    expect(overview.overallScore).toBe(87.5)
    expect(overview.progressPercent).toBe(62)
    expect(overview.warnings).toEqual([])
  })

  it('never derives scores from weights alone', () => {
    const overview = mergeCourseScoreOverview({
      courseKey: '1:2',
      checkedAt: '2026-11-26T04:00:00.000Z',
      weights: {
        weights: [
          {
            key: 'weight:作业',
            label: '作业',
            weightPercent: 100,
            earnedScore: null,
            fullScore: null,
            detail: null
          }
        ],
        overallScore: null,
        maxScore: null
      }
    })
    expect(overview.availability).toBe('partial')
    expect(overview.overallScore).toBeNull()
    expect(overview.warnings).toContain('课程总评成绩暂未获取')
    expect(overview.warnings).toContain('课程学习进度暂未获取')
  })

  it('reports unavailable when every source is missing', () => {
    const overview = mergeCourseScoreOverview({
      courseKey: '1:2',
      checkedAt: '2026-11-26T04:00:00.000Z',
      warnings: ['成绩权重接口返回 HTTP 403']
    })
    expect(overview.availability).toBe('unavailable')
    expect(overview.weights).toEqual([])
    expect(overview.overallScore).toBeNull()
    expect(overview.warnings[0]).toBe('成绩权重接口返回 HTTP 403')
    expect(overview.warnings).toContain('未读取到成绩构成权重，部分课程可能未对学生开放该配置')
  })
})

// ---------------------------------------------------------------------------
// 4. 课程公告
// ---------------------------------------------------------------------------

describe('course messages', () => {
  it('normalizes course messages into notice records', () => {
    const notices = parseCourseMessagesJson(
      {
        data: {
          list: [
            {
              id: '9001',
              title: '第三章作业已发布',
              content: '<p>请于本周五前完成</p>',
              createrName: '王老师',
              sendTime: '2026-11-20 09:30:00',
              isread: 0,
              url: 'https://mooc1.chaoxing.com/notice?id=1',
              courseName: '数据结构'
            }
          ]
        }
      },
      '数据结构'
    )
    expect(notices).toHaveLength(1)
    expect(notices[0]).toEqual({
      externalId: 'course-msg:9001',
      title: '第三章作业已发布',
      body: '请于本周五前完成',
      category: 'course',
      sender: '王老师',
      courseName: '数据结构',
      publishedAt: '2026-11-20T01:30:00.000Z',
      read: false,
      url: 'https://mooc1.chaoxing.com/notice?id=1'
    })
  })

  it('drops entries without ids and unsafe links', () => {
    const notices = parseCourseMessagesJson({
      data: [
        { title: '缺少 id', content: 'x' },
        { id: '9002', title: '外链', url: 'javascript:alert(1)', content: 'y' }
      ]
    })
    expect(notices).toHaveLength(1)
    expect(notices[0]?.externalId).toBe('course-msg:9002')
    expect(notices[0]?.url).toBeNull()
    expect(notices[0]?.publishedAt).toBe('')
    expect(notices[0]?.courseName).toBeNull()
    expect(notices[0]?.category).toBe('notice')
  })

  it('returns an empty list for malformed payloads', () => {
    expect(parseCourseMessagesJson(null)).toEqual([])
    expect(parseCourseMessagesJson({ data: { list: [] } })).toEqual([])
    expect(parseCourseMessagesJson('oops')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 5. 学期、红点与任务状态
// ---------------------------------------------------------------------------

describe('semester and redpoint probes', () => {
  it('parses semester lists', () => {
    const semesters = parseSemesterListJson({
      data: {
        list: [
          { id: '2026-1', name: '2026 学年第一学期', current: 1 },
          { semesterId: 20252, semesterName: '2025-2026 第二学期' }
        ]
      }
    })
    expect(semesters).toEqual([
      { id: '2026-1', name: '2026 学年第一学期', current: true },
      { id: '20252', name: '2025-2026 第二学期', current: false }
    ])
    expect(parseSemesterListJson({ data: { list: [] } })).toEqual([])
  })

  it('parses redpoint counts without inventing zero', () => {
    expect(parseWorkExamRedpointJson(5)).toBe(5)
    expect(parseWorkExamRedpointJson({ data: { count: 3 } })).toBe(3)
    expect(parseWorkExamRedpointJson({ data: { data: { redpoint: 0 } } })).toBe(0)
    expect(parseWorkExamRedpointJson({ data: {} })).toBeNull()
    expect(parseWorkExamRedpointJson('x')).toBeNull()
  })

  it('parses task status arrays and objects', () => {
    expect(
      parseTaskStatusJson({
        data: [
          { type: 'work', count: 2 },
          { type: 'exam', count: 4 }
        ]
      })
    ).toEqual({ pendingWorkCount: 2, pendingExamCount: 4 })
    expect(parseTaskStatusJson({ data: { work: 3, exam: { count: 1 } } })).toEqual({
      pendingWorkCount: 3,
      pendingExamCount: 1
    })
    expect(parseTaskStatusJson({ data: { workCount: 0 } })).toEqual({
      pendingWorkCount: 0,
      pendingExamCount: null
    })
    expect(parseTaskStatusJson({ data: {} })).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 6. 移动端 HTML 兜底
// ---------------------------------------------------------------------------

describe('mobile HTML fallbacks', () => {
  const workHtml = `<ul>
    <li class="work-item">
      <a href="https://mooc1.chaoxing.com/mooc2/work/task?workId=123456" title="第一次作业">第一次作业</a>
      <p class="status">未提交</p>
      <p>截止时间：2026-11-30 23:59</p>
    </li>
    <li>
      <a href="javascript:void(0)" title="第二次作业">第二次作业</a>
      <span>已提交</span>
      <span>得分：88</span>
      <span>满分：100</span>
    </li>
  </ul>`

  it('parses work rows with real fields only', () => {
    const records = parseMobileWorkListHtml(workHtml)
    expect(records).toHaveLength(2)
    expect(records[0]).toEqual({
      externalId: 'mobile-work:123456',
      title: '第一次作业',
      courseName: null,
      statusText: '未提交',
      dueAt: '2026-11-30T15:59:00.000Z',
      score: null,
      fullScore: null,
      sourceUrl: 'https://mooc1.chaoxing.com/mooc2/work/task?workId=123456'
    })
    expect(records[1]?.externalId.startsWith('mobile-work:')).toBe(true)
    expect(records[1]?.sourceUrl).toBeNull()
    expect(records[1]?.score).toBe('88')
    expect(records[1]?.fullScore).toBe('100')
    expect(records[1]?.statusText).toBe('已提交')
  })

  it('parses exam rows with range, duration and status', () => {
    const records = parseMobileExamListHtml(`<ul>
      <li>
        <a href="https://mooc1.chaoxing.com/mooc2/exam?examId=555">期中考试</a>
        <p>2026-11-25 09:00 至 2026-11-25 11:00</p>
        <p>时长 120 分钟</p>
        <p>未参加</p>
      </li>
    </ul>`)
    expect(records).toHaveLength(1)
    expect(records[0]).toEqual({
      externalId: 'mobile-exam:555',
      title: '期中考试',
      courseName: null,
      startAt: '2026-11-25T01:00:00.000Z',
      endAt: '2026-11-25T03:00:00.000Z',
      durationMinutes: 120,
      examStatus: '未参加',
      answerStatus: '',
      score: null,
      mode: null,
      sourceUrl: 'https://mooc1.chaoxing.com/mooc2/exam?examId=555'
    })
  })

  it('returns empty arrays for blocked or login pages', () => {
    expect(parseMobileWorkListHtml('<html>没有此页面访问权限</html>')).toEqual([])
    expect(parseMobileExamListHtml('<html>antispider 安全验证</html>')).toEqual([])
    expect(parseMobileWorkListHtml('')).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// URL 构建与白名单
// ---------------------------------------------------------------------------

describe('URL builders', () => {
  it('builds https URLs inside the chaoxing allowlist', () => {
    expect(buildChapterGearUrl('100003001', '12345')).toBe(
      'https://mooc1-api.chaoxing.com/gas/clazz?id=100003001&personid=12345&fields=id%2Cclazzid%2Ccourseid%2Cknowledge%2Cname&view=json'
    )
    expect(buildChapterGearUrl('100003001')).toContain('view=json')
    expect(buildKnowledgeNodeUrl('101', '200003001')).toContain(
      'https://mooc1-api.chaoxing.com/gas/knowledge?id=101&courseid=200003001'
    )
    expect(buildNodeJobStatusUrl()).toBe('https://mooc1-api.chaoxing.com/job/myjobsnodesmap')
    expect(buildSemesterListUrl()).toBe('https://mooc1-api.chaoxing.com/mycourse/getsemesterlist')
    expect(buildCourseMessagesUrl('100003001', 0, -5)).toBe(
      'https://mooc1-api.chaoxing.com/courseapi/msg-list?clazzid=100003001&limit=1&offset=0'
    )
    expect(buildCourseDetailStdUrl('1', '2', '3')).toBe(
      'https://mooc1-api.chaoxing.com/phone/moocAnalysis/coursedetails-std-client?courseid=1&clazzid=2&cpi=3'
    )
    expect(buildSelfScoreDetailUrl('1', '2')).toBe(
      'https://mooc1-api.chaoxing.com/phone/moocanalysis/selfscoredetail?courseid=1&clazzid=2'
    )
    expect(buildStudyInfoUrl('1', '2', '3', '4')).toBe(
      'https://mooc1-api.chaoxing.com/widget/userStudyInfo/studyInfo?courseid=1&clazzid=2&uid=3&cpi=4'
    )
    expect(buildWorkExamRedpointUrl('1', '2', '3')).toBe(
      'https://mooc1-api.chaoxing.com/api/workexam/redpoint?courseid=1&clazzid=2&cpi=3'
    )
    expect(buildTaskStatusUrl('2')).toBe(
      'https://mooc1-api.chaoxing.com/api/task-status?classid=2&qtype=work%2Cexam'
    )
    expect(buildMobileWorkListUrl('1', '2')).toBe(
      'https://mooc1.chaoxing.com/phone/moocAnalysis/workList?courseid=1&clazzid=2'
    )
    expect(buildMobileExamListUrl('1', '2')).toBe(
      'https://mooc1.chaoxing.com/phone/moocAnalysis/examList?courseid=1&clazzid=2'
    )
  })

  it('rejects invalid identifiers and off-allowlist hosts', () => {
    expect(buildChapterGearUrl('abc')).toBeNull()
    expect(buildChapterGearUrl('1', 'bad cpi')).toBeNull()
    expect(buildKnowledgeNodeUrl('', '2')).toBeNull()
    expect(buildCourseMessagesUrl('1;drop')).toBeNull()
    expect(buildTaskStatusUrl('1', 'work,shell')).toBeNull()
    expect(buildScoreWeightsUrl('1', '2', 'evil.example.com')).toBeNull()
    expect(buildScoreWeightsUrl('1', '2', 'https://mooc1-api.chaoxing.com')).toBeNull()
    expect(buildScoreWeightsUrl('1', '2', 'learn.chaoxing.com')).toContain(
      'https://learn.chaoxing.com/scoreAnalysis/phone/getweights'
    )
    expect(buildMobileWorkListUrl('1', 'x')).toBeNull()
  })

  it('validates the node job status form', () => {
    expect(
      buildNodeJobStatusForm({
        nodes: ['102', '103', '102', 'bad'],
        cpi: '12345',
        userId: '999',
        clazzId: '100003001',
        courseId: '200003001'
      })
    ).toEqual({
      nodes: '102,103',
      cpi: '12345',
      userid: '999',
      clazzid: '100003001',
      courseid: '200003001',
      view: 'json'
    })
    expect(
      buildNodeJobStatusForm({
        nodes: [],
        cpi: '12345',
        userId: '999',
        clazzId: '1',
        courseId: '2'
      })
    ).toBeNull()
    expect(
      buildNodeJobStatusForm({
        nodes: ['1'],
        cpi: '12345',
        userId: 'x',
        clazzId: '1',
        courseId: '2'
      })
    ).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 只读客户端
// ---------------------------------------------------------------------------

describe('ChaoxingCookieApiClient', () => {
  it('fetches and parses chapter gear JSON', async () => {
    const transport = new FakeTransport(() => jsonResponse(nestedGearPayload))
    const client = new ChaoxingCookieApiClient(transport, { requestGapMs: 0 })
    const result = await client.fetchChapterGear('100003001', '12345')
    expect(result.ok).toBe(true)
    expect(result.value?.chapters).toHaveLength(2)
    expect(result.warnings).toEqual([])
    expect(transport.calls[0]?.url).toContain('/gas/clazz?id=100003001&personid=12345')
  })

  it('rejects invalid scope before any request', async () => {
    const transport = new FakeTransport(() => jsonResponse({}))
    const client = new ChaoxingCookieApiClient(transport, { requestGapMs: 0 })
    const chapter = await client.fetchChapterGear('not-a-number')
    expect(chapter.ok).toBe(false)
    expect(chapter.warnings[0]).toContain('班级 ID 无效')
    const score = await client.fetchScoreWeights(
      { courseId: '1', clazzId: '2' },
      { host: 'evil.example.com' }
    )
    expect(score.ok).toBe(false)
    expect(transport.calls).toHaveLength(0)
  })

  it('degrades on WAF pages, HTTP errors, invalid JSON and HTML redirects', async () => {
    const waf = await clientWith(htmlResponse('<html>请完成安全验证</html>')).fetchChapterGear('1')
    expect(waf.ok).toBe(false)
    expect(waf.warnings[0]).toContain('安全验证')

    const forbidden = await clientWith(jsonResponse({}, 403)).fetchScoreWeights({
      courseId: '1',
      clazzId: '2'
    })
    expect(forbidden.ok).toBe(false)
    expect(forbidden.status).toBe(403)
    expect(forbidden.warnings[0]).toContain('登录状态可能已失效')

    const invalidJson = await clientWith(htmlResponse('not json')).fetchSemesterList()
    expect(invalidJson.ok).toBe(false)
    expect(invalidJson.warnings[0]).toContain('不是有效 JSON')

    const htmlRedirect = await clientWith(htmlResponse('<html>login</html>')).fetchSemesterList()
    expect(htmlRedirect.ok).toBe(false)
    expect(htmlRedirect.warnings[0]).toContain('HTML 页面')

    const unrecognized = await clientWith(jsonResponse({ ok: 1 })).fetchScoreWeights({
      courseId: '1',
      clazzId: '2'
    })
    expect(unrecognized.ok).toBe(false)
    expect(unrecognized.warnings[0]).toContain('结构未识别')
  })

  it('returns warnings instead of throwing on transport errors', async () => {
    const transport = new FakeTransport(() => {
      throw new Error('offline')
    })
    const client = new ChaoxingCookieApiClient(transport, { requestGapMs: 0 })
    const result = await client.fetchSemesterList()
    expect(result.ok).toBe(false)
    expect(result.warnings[0]).toContain('请求失败')
  })

  it('submits the node status form only when postForm is supported', async () => {
    const withoutPost: ChaoxingCookieTransport = {
      get: async () => jsonResponse({})
    }
    const noPostResult = await new ChaoxingCookieApiClient(withoutPost, {
      requestGapMs: 0
    }).fetchNodeJobStatusForCourse(
      { courseId: '200003001', clazzId: '100003001', cpi: '12345', userId: '999' },
      ['102', '103']
    )
    expect(noPostResult.ok).toBe(false)
    expect(noPostResult.warnings[0]).toContain('不支持')

    const transport = new FakeTransport(() =>
      jsonResponse({ data: [{ nodeid: '102', unfinishedCount: 0, totalCount: 2 }] })
    )
    const client = new ChaoxingCookieApiClient(transport, { requestGapMs: 0 })
    const result = await client.fetchNodeJobStatusForCourse(
      { courseId: '200003001', clazzId: '100003001', cpi: '12345', userId: '999' },
      ['102', '103']
    )
    expect(result.ok).toBe(true)
    expect(result.value?.get('102')?.completed).toBe(true)
    expect(transport.calls[0]?.form).toEqual({
      nodes: '102,103',
      cpi: '12345',
      userid: '999',
      clazzid: '100003001',
      courseid: '200003001',
      view: 'json'
    })
  })

  it('fetches score weights, messages, semesters and task status', async () => {
    const weightsClient = clientWith(jsonResponse(weightsPayload))
    const weights = await weightsClient.fetchScoreWeights({ courseId: '1', clazzId: '2' })
    expect(weights.ok).toBe(true)
    expect(weights.value?.weights).toHaveLength(3)

    const messageTransport = new FakeTransport(() =>
      jsonResponse({ data: { list: [{ id: '1', title: '公告', content: '正文' }] } })
    )
    const messageClient = new ChaoxingCookieApiClient(messageTransport, { requestGapMs: 0 })
    const messages = await messageClient.fetchCourseMessages(
      { courseId: '1', clazzId: '2', courseName: '数据结构' },
      { limit: 5, offset: 10 }
    )
    expect(messages.ok).toBe(true)
    expect(messages.value?.[0]?.externalId).toBe('course-msg:1')
    expect(messageTransport.calls[0]?.url).toContain('limit=5&offset=10')

    const semester = await clientWith(
      jsonResponse({ data: { list: [{ id: '1', name: '学期', current: true }] } })
    ).fetchSemesterList()
    expect(semester.value?.[0]?.current).toBe(true)

    const taskStatus = await clientWith(
      jsonResponse({ data: [{ type: 'work', count: 2 }] })
    ).fetchTaskStatus({ courseId: '1', clazzId: '2' })
    expect(taskStatus.value).toEqual({ pendingWorkCount: 2, pendingExamCount: null })
  })

  it('fetches mobile HTML fallbacks', async () => {
    const transport = new FakeTransport(() =>
      htmlResponse('<ul><li><a href="/work/task?workId=42">作业</a></li></ul>')
    )
    const client = new ChaoxingCookieApiClient(transport, { requestGapMs: 0 })
    const result = await client.fetchMobileWorkList({ courseId: '1', clazzId: '2' })
    expect(result.ok).toBe(true)
    expect(result.value?.[0]?.externalId).toBe('mobile-work:42')
    expect(result.value?.[0]?.sourceUrl).toBe('https://mooc1.chaoxing.com/work/task?workId=42')
  })

  it('honors cancellation and request gaps', async () => {
    const controller = new AbortController()
    controller.abort()
    const transport = new FakeTransport(() => jsonResponse({ data: { list: [] } }))
    const cancelled = await new ChaoxingCookieApiClient(transport, {
      requestGapMs: 0
    }).fetchSemesterList({ signal: controller.signal })
    expect(cancelled.ok).toBe(false)
    expect(cancelled.warnings[0]).toBe('操作已取消')
    expect(transport.calls).toHaveLength(0)

    let clock = 0
    const sleeps: number[] = []
    const gapTransport = new FakeTransport(() =>
      jsonResponse({ data: { list: [{ id: '1', name: '学期' }] } })
    )
    const client = new ChaoxingCookieApiClient(gapTransport, {
      requestGapMs: 100,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms)
        clock += ms
      }
    })
    await client.fetchSemesterList()
    await client.fetchSemesterList()
    expect(sleeps).toEqual([100])
    expect(gapTransport.calls).toHaveLength(2)
  })

  it('caps course message limits and offsets', () => {
    expect(buildCourseMessagesUrl('1', 1000, 999999)).toContain('limit=100&offset=10000')
  })

  it('sends the same-origin ananas PDF viewer referer when querying ananas status', async () => {
    const transport = new FakeTransport(() =>
      jsonResponse({
        status: 'success',
        filename: 'chapter1.pdf',
        pdf: 'https://s3.ananas.chaoxing.com/doc/chapter1.pdf',
        download: 'https://d0.ananas.chaoxing.com/download/abc1234567890abcdef',
        pagenum: 16,
        length: 48128
      })
    )
    const client = new ChaoxingCookieApiClient(transport, { requestGapMs: 0 })
    const result = await client.fetchAnanasPdfStatus('abc1234567890abcdef')
    expect(result.ok).toBe(true)
    expect(result.value?.pageCount).toBe(16)
    expect(transport.calls[0]?.options?.referer).toBe(
      'https://mooc1.chaoxing.com/ananas/modules/pdf/index.html'
    )
  })

  it('reports explicit platform permission denials clearly instead of unknown structure', async () => {
    const deniedWeights = await clientWith(
      jsonResponse({ result: 0, msg: '无效权限的用户' })
    ).fetchScoreWeights({ courseId: '1', clazzId: '2' })
    expect(deniedWeights.ok).toBe(false)
    expect(deniedWeights.warnings[0]).toContain('无效权限的用户')
    expect(deniedWeights.warnings[0]).not.toContain('响应结构未识别')

    const deniedDetail = await clientWith(
      jsonResponse({ status: false, msg: '无效权限的用户' })
    ).fetchCourseDetailStd({ courseId: '1', clazzId: '2' })
    expect(deniedDetail.ok).toBe(false)
    expect(deniedDetail.warnings[0]).toContain('无效权限的用户')
  })
})
