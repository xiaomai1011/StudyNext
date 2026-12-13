import { describe, expect, it } from 'vitest'
import { UNKNOWN_DUE_AT, UNIPUS_EXAM_LIST_URL } from '@shared/constants'
import {
  mergeUnipusCourseContent,
  parseUnipusChapters,
  parseUnipusContentChapters,
  parseUnipusContinueStudy,
  parseUnipusCourseOutline,
  parseUnipusCourseProgress,
  parseUnipusCourses,
  parseUnipusExams,
  parseUnipusHomework,
  parseUnipusMaterials,
  parseUnipusNotices,
  parseUnipusPage,
  parseUnipusScoreOverview,
  parseUnipusUnitLeafProgress,
  unipusTimestamp
} from '../../src/main/integrations/unipus/parsers'

const checkedAt = '2026-12-08T08:00:00.000Z'

describe('U校园 response parsers', () => {
  it('maps course identities, classification and exact platform progress including zero', () => {
    const result = parseUnipusCourses({
      code: 1,
      msg: 'SUCCESS',
      success: true,
      value: {
        courseList: [
          {
            id: 91,
            schCourseId: 'school-91',
            name: '<b>英语</b> &amp; 写作',
            classId: 7,
            className: '三班',
            semester: '2026 秋季',
            category: '必修',
            courseResourceList: [
              {
                id: 201,
                resourceId: 'course-v3:Unipus+xsldxyyzhdxjc1+20260506',
                instanceId: 'course-v3:fixture+xsldxyyzhdxjc1+20260506',
                strategyId: 401,
                finishPointNum: 5,
                totalPointNum: 9
              },
              { id: 202, finishPointNum: 0, totalPointNum: 3 }
            ]
          },
          {
            id: 92,
            name: '翻译',
            courseResourceId: 505,
            finishPointNum: 0,
            totalPointNum: 0,
            archived: true,
            startTime: '2026-09-01'
          },
          { name: '缺少标识' },
          null
        ]
      }
    })
    expect(result).toMatchObject([
      {
        source: 'unipus',
        externalId: 'unipus:course:school-91',
        instanceId: '91',
        name: '英语 & 写作',
        code: '7',
        clazzId: '7',
        className: '三班',
        semester: '2026 秋季',
        category: '必修',
        learningProgress: { finishedPoints: 5, totalPoints: 12 },
        resources: [
          {
            courseResourceId: '201',
            resourceId: 'course-v3:Unipus+xsldxyyzhdxjc1+20260506',
            courseInstanceId: 'course-v3:fixture+xsldxyyzhdxjc1+20260506'
          },
          { courseResourceId: '202' }
        ],
        sourceUrl: 'https://uai.unipus.cn/app/cmgt/resource-detail/201'
      },
      {
        externalId: 'unipus:inst:92',
        code: '505',
        category: '已归档',
        semester: '2026年9月',
        learningProgress: { finishedPoints: 0, totalPoints: 0 }
      }
    ])
    expect(parseUnipusCourses({ data: { courseList: [] } })).toEqual([])
    expect(() => parseUnipusCourses({ code: 1, data: {} })).toThrow('无法识别')
  })

  it('derives the resume unit but rejects the obsolete course-v3 legacy shell', () => {
    const url =
      '/_explorationpc_default/pc.html?cid=42&appid=116#/course-v3:Unipus+xsldxyyzhdxjc1+20260506/courseware/u5/u5g565/u5g596/u5g599'
    const continueStudyData = {
      courseId: 42,
      groupId: 'u5g599',
      path: 'u5/u5g565/u5g596/u5g599',
      url
    }
    const response = { code: 1, msg: 'SUCCESS', value: { continueStudyData }, success: true }
    expect(parseUnipusContinueStudy(response)).toEqual({
      unitId: 'u5',
      launchContext: null,
      url: null
    })
    const legacy = url.replace('course-v3:', 'course-v2:')
    expect(
      parseUnipusContinueStudy({ continueStudyData: { ...continueStudyData, url: legacy } })
    ).toMatchObject({ unitId: 'u5', url: `https://ucontent.unipus.cn${legacy}` })
    expect(
      parseUnipusContinueStudy({ continueStudyData: { ...continueStudyData, unitId: 'u2' } }).unitId
    ).toBe('u2')
    expect(
      parseUnipusContinueStudy({
        continueStudyData: { ...continueStudyData, url: `${legacy}?u-openid=PRIVATE` }
      }).url
    ).toBeNull()
  })

  it('rebuilds continue-study shell URLs with only safe routing parameters and path segments', () => {
    const base = 'https://ucontent.unipus.cn/_ipublishpc_default/pc.html'
    const route = '#/course-v3:fixture/courseware/u5/u5g2'
    const url = `${base}?theme=blue&cid=9&opaque=fixture-nonce&transient=fixture-extra${route}`
    expect(parseUnipusContinueStudy({ continueStudyData: { url } }).url).toBe(
      `${base}?cid=9&theme=blue${route}`
    )
    expect(parseUnipusContinueStudy({ continueStudyData: { url: `${url}/%2Fbad` } }).url).toBeNull()
    expect(
      parseUnipusContinueStudy({ continueStudyData: { url: `${url}?opaque=value` } }).url
    ).toBeNull()
  })

  it('accepts an iPublish courseware root as a launch context but not a unit link', () => {
    const baseUrl = 'https://ucontent.unipus.cn/_ipublishpc_default/pc.html?cid=9'
    const url = `${baseUrl}#/course-v3:fixture/courseware`
    const parse = (url: string) =>
      parseUnipusContinueStudy({ continueStudyData: { url, path: 'u5' } })
    expect(parse(url)).toMatchObject({
      unitId: 'u5',
      url: null,
      launchContext: {
        baseUrl,
        shell: 'ipublish',
        classId: '9',
        courseInstanceId: 'course-v3:fixture'
      }
    })
    for (const invalid of [
      url.replace('ucontent.unipus.cn', 'ucontent.unipus.cn.invalid'),
      url.replace('cid=9', 'cid=9&cid=10'),
      url.replace('cid=9', 'cid=9&sourceCallBackUrl=https%3A%2F%2Finvalid.example'),
      url.replace('course-v3:fixture', 'bad%2Finstance')
    ]) {
      expect(parse(invalid)).toMatchObject({ url: null, launchContext: null })
    }
  })

  it('maps ordered units, required/elective strategy, exact deadlines and official continue links', () => {
    const detail = parseUnipusContinueStudy({
      data: { continueStudyData: { unitId: 1, url: '//ucontent.unipus.cn/course/123?unit=1' } }
    })
    expect(detail).toEqual({
      unitId: '1',
      url: 'https://ucontent.unipus.cn/course/123?unit=1',
      launchContext: null
    })
    const chapters = parseUnipusChapters(
      {
        code: 1,
        value: {
          courseUnitStrategyList: [
            {
              unitId: 2,
              sort: 5,
              unitName: '阅读拓展',
              requiredTask: [],
              electiveTask: [{ id: 'read', title: '读文章', type: 'reading' }]
            },
            {
              unitId: 1,
              sort: 0,
              unitName: '<b>第一单元</b>',
              caption: '<style>.hide { color: red }</style><p>课程目标</p>',
              studyEndTime: '2026-12-20 12:30:00',
              requiredTask: [
                {
                  taskId: 12,
                  name: '观看片段',
                  kind: 'video',
                  finishStatus: 1,
                  durationMinutes: 10
                }
              ],
              finishPointNum: 2,
              totalPointNum: 4
            },
            { unitId: 3, unitName: '无任务的单元' }
          ]
        }
      },
      'r1',
      detail
    )
    expect(chapters.map((chapter) => chapter.title)).toEqual([
      '第一单元',
      '无任务的单元',
      '阅读拓展'
    ])
    expect(chapters[0]).toMatchObject({
      source: 'unipus',
      externalId: 'unipus:unit:r1:1',
      progress: 50,
      sourceUrl: detail.url,
      learningStrategy: {
        requirement: 'required',
        caption: '课程目标',
        studyEndAt: '2026-12-20T04:30:00.000Z',
        requiredTaskCount: 1,
        electiveTaskCount: null
      },
      points: [
        {
          externalId: 'unipus:unit:r1:1:point:12',
          title: '观看片段',
          completed: true,
          kind: 'video',
          durationMinutes: 10
        }
      ]
    })
    expect(chapters[2]?.learningStrategy).toMatchObject({
      requirement: 'elective',
      requiredTaskCount: 0,
      electiveTaskCount: 1
    })
    expect(chapters[1]?.learningStrategy).toMatchObject({
      requirement: null,
      requiredTaskCount: null,
      electiveTaskCount: null
    })
    expect(parseUnipusContinueStudy({ continueStudyData: { url: '/lesson/2' } }).url).toBe(
      'https://ucontent.unipus.cn/lesson/2'
    )
    for (const url of [
      'https://ucontent.unipus.cn.evil.invalid/',
      'https://uai.unipus.cn/a?jwt=SYNTHETIC',
      'https://sso.unipus.cn/a',
      'javascript:0',
      'http://uai.unipus.cn/a'
    ]) {
      expect(parseUnipusContinueStudy({ continueStudyData: { url } }).url).toBeNull()
    }
    expect(unipusTimestamp(1_800_000_000)).toBe(unipusTimestamp(1_800_000_000_000))
    expect(unipusTimestamp('not a time')).toBeNull()
  })

  it('counts strategy IDs without turning them into study points and supplies a textbook link', () => {
    const [chapter] = parseUnipusChapters(
      {
        courseUnitStrategyList: [
          {
            unitId: 'u1',
            unitName: 'Unit 1',
            requiredTask: ['u1g1', 'u1g7'],
            electiveTask: ['u1g3'],
            taskList: [{ nodeId: 'u1g1', name: 'u1g1' }, { title: 'u1g3' }],
            finishPointNum: 2,
            totalPointNum: 5
          }
        ]
      },
      'book',
      { unitId: 'u1', url: null }
    )
    expect(chapter).toMatchObject({
      learningStrategy: { requiredTaskCount: 2, electiveTaskCount: 1 },
      points: [],
      progress: 40,
      sourceUrl: 'https://uai.unipus.cn/app/cmgt/resource-detail/book'
    })
  })

  it('parses courseware titles, kinds and routes, using completion only where available', () => {
    const courseInstanceId = 'course-v2:fixture+textbook+20260506'
    const route = { courseResourceId: 'book', courseInstanceId, classId: '9' }
    const baseUrl = `https://ucontent.unipus.cn/_explorationpc_default/pc.html?cid=9&appid=116#/${courseInstanceId}/courseware/u1`
    const strategy = parseUnipusChapters(
      {
        courseUnitStrategyList: [
          { unitId: 'u1', unitName: '第一单元', requiredTask: ['u1g1', 'u1g7'], progress: 35 }
        ]
      },
      route.courseResourceId
    )
    const outline = {
      code: 0,
      course: JSON.stringify({
        units: [
          {
            id: 'u1',
            title: 'Unit 1',
            nodes: [
              { id: 'u1g1', title: 'Learning objectives', tab_type: 'text' },
              {
                id: 'u1g2',
                title: 'Part I Lead-in',
                groups: [
                  { id: 'u1g3', title: 'Conversation', tab_type: 'audio' },
                  { id: 'u1g4', title: 'Introduction', tab_type: 'video' }
                ]
              },
              {
                id: 'u1g5',
                title: 'Passage A',
                groups: [
                  { id: 'u1g6', title: 'New words and expressions', tab_type: 'text' },
                  {
                    id: 'u1g7',
                    title: 'Global reading',
                    tab_type: 'test',
                    groups: [{ id: 'u1g8', title: 'Reading quiz', tab_type: 'quiz' }]
                  }
                ]
              },
              { id: 'u1g9', title: 'Discussion', tab_type: 'discussion' },
              { id: 'u1g10', title: 'Part III Writing', tab_type: 'writing' }
            ]
          }
        ]
      })
    }
    const progress = {
      code: 0,
      course_progress: JSON.stringify({
        u1g2: { pass: 1 },
        'u1/u1g2/u1g3': { pass: 1 },
        work: [
          { group_id: 'u1g4', pass: 0 },
          { id: 'u1g8', pass: 1 },
          { id: 'u1g6', pass: 1 }
        ]
      })
    }
    const [chapter] = parseUnipusContentChapters(outline, progress, route, strategy)
    expect(chapter).toMatchObject({
      externalId: 'unipus:unit:book:u1',
      title: 'Unit 1',
      sourceUrl: baseUrl,
      learningStrategy: { requiredTaskCount: 2 },
      progress: 42.86,
      sections: [
        { title: 'Learning objectives', kind: 'reading', completed: false },
        { title: 'Part I Lead-in', completed: true },
        { title: 'Conversation', kind: 'video', completed: true },
        { title: 'Introduction', kind: 'video', completed: false },
        { title: 'Passage A' },
        { title: 'New words and expressions', kind: 'reading', completed: true },
        { title: 'Global reading', kind: 'quiz' },
        {
          title: 'Reading quiz',
          kind: 'quiz',
          completed: true,
          sourceUrl: `${baseUrl}/u1g5/u1g7/u1g8`
        },
        { title: 'Discussion', kind: 'discussion', completed: false },
        { title: 'Part III Writing', kind: 'assignment', completed: false }
      ],
      points: [
        { title: 'Learning objectives', kind: 'reading', completed: false },
        { title: 'Conversation', kind: 'video', completed: true },
        { title: 'Introduction', kind: 'video', completed: false },
        { title: 'New words and expressions', kind: 'reading', completed: true },
        { title: 'Reading quiz', kind: 'quiz', completed: true },
        { title: 'Discussion', kind: 'discussion', completed: false },
        { title: 'Part III Writing', kind: 'assignment', completed: false }
      ]
    })
    expect(parseUnipusContentChapters(outline, null, route, strategy)[0]).toMatchObject({
      sourceUrl: baseUrl,
      progress: 35,
      points: [],
      sections: expect.arrayContaining([{ ...chapter?.sections?.[7], completed: false }])
    })
    expect(parseUnipusContentChapters({ code: 0, course: '{' }, progress, route, strategy)).toEqual(
      strategy
    )
  })

  it('parses unit leaf states and strategy hints without turning invalid states into tasks', () => {
    const raw = {
      code: 0,
      rt: {
        leafs: {
          u5g1: {
            state: { pass: 1, pass2: 0 },
            strategies: { required: true, end_time: '2026-12-20' }
          },
          u5g2: { state: { pass: 0, pass2: 1 } },
          '/u5/u5g3': { state: { pass: 0, pass2: 0 }, strategies: { required: false } },
          u5g4: { state: { pass: 9 } },
          'u5/../u1': { state: { pass: 1 } }
        }
      }
    }
    expect(parseUnipusUnitLeafProgress(raw)).toEqual(
      new Map([
        ['u5g1', { completed: true, required: true, studyEndAt: '2026-12-19T16:00:00.000Z' }],
        ['u5g2', { completed: true, required: null, studyEndAt: null }],
        ['u5/u5g3', { completed: false, required: false, studyEndAt: null }]
      ])
    )
    expect(parseUnipusUnitLeafProgress({ ...raw, code: 403 })).toBeNull()
    expect(parseUnipusUnitLeafProgress({ code: 0, rt: { leafs: [] } })).toBeNull()
    expect(parseUnipusUnitLeafProgress({ code: 0, rt: { leafs: {} } })).toBeNull()
  })

  it('uses unit states in preference to aggregate progress and does not count headings as tasks', () => {
    const outline = parseUnipusCourseOutline({
      code: 0,
      course: {
        units: [
          {
            id: 'u5',
            title: 'Unit 5',
            nodes: [
              { id: 'u5g1', title: 'Learning objectives', type: 'text' },
              {
                id: 'u5g2',
                title: 'Passage A',
                groups: [
                  { id: 'reading', title: 'Global reading', type: 'text' },
                  { id: 'writing', title: 'Part III Writing' }
                ]
              }
            ]
          },
          { id: 'u6', title: 'Unit 6', nodes: [{ id: 'reading', title: 'Other unit' }] }
        ]
      }
    })
    const courseProgress = parseUnipusCourseProgress({
      code: 0,
      rt: {
        leafs: { reading: { state: { pass: 1 } }, u5g1: { state: { pass: 1 } } }
      }
    })
    const leaves = parseUnipusUnitLeafProgress({
      code: 0,
      rt: {
        leafs: {
          'u5/u5g2/reading': { state: { pass: 0 } },
          writing: { state: { pass: 0, pass2: 1 } },
          unnamed: { state: { pass: 0 } }
        }
      }
    })
    if (!outline || !leaves) throw new Error('Invalid test fixture')
    const courseInstanceId = 'course-v3:fixture+book'
    const [first, second] = mergeUnipusCourseContent(
      { outline, courseProgress, unitProgress: new Map([['u5', leaves]]) },
      { courseResourceId: 'book', courseInstanceId, classId: '9' },
      []
    )
    expect(first).toMatchObject({
      progress: 33.33,
      sections: [
        { title: 'Learning objectives', completed: false },
        { title: 'Passage A' },
        {
          title: 'Global reading',
          completed: false,
          sourceUrl: 'https://uai.unipus.cn/app/cmgt/resource-detail/book'
        },
        { title: 'Part III Writing', completed: true }
      ],
      points: [
        { title: 'Global reading', completed: false },
        { title: 'Part III Writing', completed: true }
      ]
    })
    expect(second).toMatchObject({
      sections: [{ title: 'Other unit', completed: false }],
      points: []
    })
  })

  it('deduplicates homework across status pages and links iWrite/iTranslate records without copying auth links', () => {
    const tasks = parseUnipusHomework(
      [
        {
          status: 2,
          items: [
            {
              id: 9,
              name: '作文',
              submitStatus: 1,
              rateStatus: 2,
              score: 0,
              totalPoints: 10,
              versionId: 'v1',
              workType: 1,
              courseId: 42,
              workEndTime: '2026-12-30T10:00:00Z',
              allSubject: 1
            }
          ]
        },
        {
          status: 1,
          items: [
            { id: 9, name: '旧作业状态' },
            { id: 8, name: '等待批阅', submitStatus: 1, rateStatus: 0 },
            { id: 7, name: '后续提交', submitStatus: 1 }
          ]
        },
        {
          status: 0,
          items: [
            { id: 7, name: '待作答', courseId: 42, teacherName: ' <b>测试教师</b> ' },
            { id: 6, name: '退回修改', sendbackFlag: 1, endTime: '2026-12-30' }
          ]
        }
      ],
      {
        data: {
          homework: {
            items: [
              { id: 8, platform: 'UAI', name: '聚合副本' },
              {
                assignmentId: '1102790758007494367',
                platform: 'iWrite',
                title: '写作',
                actionType: 'do',
                detailSsoUrl: 'https://iwrite.unipus.cn/sso?workId=8'
              },
              {
                id: 8,
                platform: 'iTranslate',
                title: '翻译',
                detailSsoUrl: 'https://itranslate.unipus.cn/task?token=SYNTHETIC'
              }
            ]
          }
        }
      }
    )
    const byId = new Map(tasks.map((task) => [task.platform.externalId, task]))
    expect(tasks).toHaveLength(6)
    expect(byId.get('unipus:uai:work:9')).toMatchObject({
      courseExternalId: 'unipus:course:42',
      scoreText: '0/10',
      input: {
        status: 'done',
        dueAt: '2026-12-30T10:00:00.000Z',
        sourceUrl: 'https://uai.unipus.cn/app/homework/my-homework/do/9?workType=1&versionId=v1',
        description: '全主观题'
      },
      platform: { source: 'unipus', platformStatusKind: 'reviewed', score: '0', fullScore: '10' }
    })
    expect(byId.get('unipus:uai:work:6')).toMatchObject({
      scoreText: null,
      platform: { platformStatusKind: 'not_submitted', score: null }
    })
    expect(byId.get('unipus:uai:work:8')?.platform.platformStatusKind).toBe('submitted')
    expect(byId.get('unipus:uai:work:7')).toMatchObject({
      courseExternalId: 'unipus:course:42',
      teacherName: '测试教师',
      scoreText: null,
      input: { dueAt: UNKNOWN_DUE_AT, status: 'done' },
      platform: { platformStatusKind: 'submitted' }
    })
    expect(byId.get('unipus:iwrite:work:1102790758007494367')?.input.sourceUrl).toBe(
      'https://iwrite.unipus.cn/sso?workId=8'
    )
    expect(byId.get('unipus:itranslate:work:8')?.input.sourceUrl).toBeNull()
    expect(parseUnipusPage({ data: { total: 10, dataList: [{}] } }, 'homework')).toEqual({
      items: [{}],
      total: 10
    })
  })

  it.each(['dataList', 'items', 'data'])(
    'accepts explicit null %s for an empty homework page',
    (field) => {
      expect(
        parseUnipusPage(
          { code: 1, msg: 'SUCCESS', value: { total: 0, [field]: null }, success: true },
          'homework'
        )
      ).toEqual({ total: 0, items: [] })
      expect(
        parseUnipusPage({ code: 1, value: { totalCount: 0, [field]: null } }, 'notices')
      ).toEqual({ total: 0, items: [] })
      expect(() => parseUnipusPage({ code: 1, value: { total: 0 } }, 'homework')).toThrow(
        '无法识别'
      )
    }
  )

  it('preserves the exam list entry and uses official detail links where available', () => {
    const listUrl = `${UNIPUS_EXAM_LIST_URL}?term=fall`
    expect(
      parseUnipusExams({
        data: {
          listUrl,
          items: [
            {
              examId: 101,
              title: '口语考试',
              startTime: '2026-12-20 13:00',
              endTime: '2026-12-20 14:00',
              score: 0,
              duration: 60,
              examStatus: '未开始',
              mode: '线上',
              detailUrl: '/utest/detail/101'
            },
            { id: 102, examName: '阅读', detailUrl: 'https://example.invalid/exam' },
            { title: '缺少 ID' }
          ]
        }
      })
    ).toMatchObject([
      {
        externalId: 'unipus:exam:101',
        title: '口语考试',
        startAt: '2026-12-20T05:00:00.000Z',
        endAt: '2026-12-20T06:00:00.000Z',
        score: '0',
        durationMinutes: 60,
        mode: '线上',
        sourceUrl: 'https://itestcloud.unipus.cn/utest/detail/101',
        listUrl
      },
      { externalId: 'unipus:exam:102', sourceUrl: listUrl, listUrl }
    ])
    expect(
      parseUnipusExams({
        items: [{ id: 1, title: '期末' }],
        listUrl: 'http://itestcloud.unipus.cn/'
      })[0]?.listUrl
    ).toBe(UNIPUS_EXAM_LIST_URL)
  })

  it('converts notifications to plain text and removes credentials before persistence', () => {
    const page = parseUnipusPage(
      {
        code: 1,
        totalCount: 1,
        value: [
          {
            messageId: 1,
            name: '<b>通知</b>',
            content:
              '<div>请阅读 &amp; 准备</div><script>bad</script><p>临时密码：SECRET-PASSWORD</p><p>u-openid: SECRET-ID</p>',
            createdTime: checkedAt,
            courseName: 'U校园英语',
            read: false
          },
          { notificationId: 'notice-2', name: '补充说明', content: null }
        ]
      },
      'notices'
    )
    expect(page.total).toBe(1)
    const notices = parseUnipusNotices(page.items, checkedAt)
    expect(notices).toMatchObject([
      {
        externalId: 'unipus:notice:1',
        title: '通知',
        category: 'course',
        body: expect.stringContaining('请阅读 & 准备'),
        publishedAt: checkedAt,
        read: false
      },
      { externalId: 'unipus:notice:notice-2', body: '', publishedAt: checkedAt }
    ])
    expect(JSON.stringify(notices)).not.toMatch(/bad|SECRET-/)
  })

  it('preserves zero scores, category weights, progress and hidden score semantics', () => {
    const data = {
      templateScoreList: [
        {
          name: '总分',
          score: 0,
          maxScore: 100,
          finishProcess: '25%',
          children: [
            {
              id: 'reading',
              name: '必修学习时长 50%',
              score: 0,
              originScore: 20,
              finishProcess: 40
            },
            { id: 'study', templateName: '教程学习成绩', percent: 50, score: 30, fullScore: 50 }
          ]
        }
      ]
    }
    const score = parseUnipusScoreOverview({ data }, 'unipus:course:42', checkedAt)
    expect(score).toMatchObject({
      availability: 'ok',
      overallScore: 0,
      maxScore: 100,
      progressPercent: 25,
      weights: [
        { key: 'reading', weightPercent: 50, earnedScore: 0, originScore: 20, progressPercent: 40 },
        { key: 'study', weightPercent: 50, earnedScore: 30, fullScore: 50 }
      ]
    })
    const hidden = parseUnipusScoreOverview(
      { data: { ...data, showScore: false } },
      'c1',
      checkedAt
    )
    expect(hidden).toMatchObject({
      scoreHidden: true,
      overallScore: null,
      weights: [
        { earnedScore: null, originScore: null },
        { earnedScore: null, originScore: null }
      ]
    })
    expect(parseUnipusScoreOverview({ templateScoreList: [] }, 'c1', checkedAt).availability).toBe(
      'unavailable'
    )
  })

  it('uses the live score template root and keeps only scored leaves with progress details', () => {
    const templateScoreList = [
      {
        templateId: '211643',
        name: '系统默认方案',
        parentId: null,
        templateType: 1,
        percent: 100,
        score: 52.9
      },
      {
        templateId: 'group-211643',
        name: '形成性评价',
        parentId: '211643',
        templateType: 0,
        percent: 100,
        score: 52.9
      },
      {
        templateId: '3606342',
        name: '必修学习时长',
        parentId: 'group-211643',
        templateType: 2,
        percent: 50,
        finishProcess: '10:44:28',
        score: 50,
        originScore: 100
      },
      {
        templateId: '3606343',
        name: '教程学习成绩',
        parentId: 'group-211643',
        templateType: 2,
        percent: 50,
        finishProcess: '120/757 任务点',
        score: 2.9,
        originScore: 5.8
      }
    ]
    expect(
      parseUnipusScoreOverview(
        { code: 1, value: { templateScoreList }, success: true },
        'c1',
        checkedAt
      )
    ).toMatchObject({
      availability: 'ok',
      overallScore: 52.9,
      maxScore: 100,
      weights: [
        {
          key: '3606342',
          weightPercent: 50,
          earnedScore: 50,
          originScore: 100,
          progressPercent: null,
          detail: '10:44:28'
        },
        {
          key: '3606343',
          weightPercent: 50,
          earnedScore: 2.9,
          originScore: 5.8,
          progressPercent: null,
          detail: '120/757 任务点'
        }
      ]
    })
    expect(
      parseUnipusScoreOverview(
        {
          value: {
            maxScore: 75,
            templateScoreList: templateScoreList.map(({ templateType: _type, ...item }) => item)
          }
        },
        'c1',
        checkedAt
      )
    ).toMatchObject({ overallScore: 52.9, maxScore: 75 })
  })

  it('maps course files and retains the course entry when a download URL is signed', () => {
    const courseUrl = 'https://uai.unipus.cn/app/cmgt/resource-detail/101'
    expect(
      parseUnipusMaterials(
        {
          code: 1,
          value: [
            {
              fileId: 1,
              fileName: '讲义.pdf',
              fileSize: 1024,
              fileType: 'pdf',
              fileUrl: '/files/lecture.pdf'
            },
            {
              id: 2,
              name: '课堂链接',
              type: 'link',
              url: 'https://ucontent.unipus.cn/library',
              size: '1 MB'
            },
            {
              id: 3,
              name: '临时文件',
              downloadUrl: 'https://ucontent.unipus.cn/download?signature=SYNTHETIC'
            },
            null
          ]
        },
        courseUrl
      )
    ).toMatchObject([
      {
        externalId: 'unipus:material:1',
        name: '讲义.pdf',
        kind: 'file',
        size: '1024 B',
        url: 'https://uai.unipus.cn/files/lecture.pdf'
      },
      {
        externalId: 'unipus:material:2',
        kind: 'link',
        size: '1 MB',
        url: 'https://ucontent.unipus.cn/library'
      },
      { externalId: 'unipus:material:3', url: null, sourceUrl: courseUrl }
    ])
  })
})
