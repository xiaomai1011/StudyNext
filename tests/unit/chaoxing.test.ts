import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  ChaoxingParseError,
  classifyHomeworkStatus,
  detectHomeworkSubmissionClosed,
  detectLoginState,
  detectSecurityChallenge,
  parseCourseFrameUrl,
  parseCourseList,
  parseExamList,
  parseChapterList,
  parseKnowledgeCardResources,
  parseMaterialList,
  parseNoticeList,
  parseHomeworkDetail,
  parseHomeworkList,
  parseTaskAttachments,
  parseProfile,
  readHiddenValue,
  resolveDeadline
} from '../../src/main/integrations/chaoxing/parsers'
import { UNKNOWN_DUE_AT } from '@shared/constants'
import { computeTaskStats, dueBucket, formatRemainingCompact, isDueAtUnknown } from '@shared/domain'
import type { Task } from '@shared/types'
import { StudyNextStore } from '../../src/main/storage/store'
import {
  ChaoxingAccessError,
  ChaoxingSessionAdapter,
  type ChaoxingAdapterLike,
  type ChaoxingPullResult
} from '../../src/main/integrations/chaoxing/adapter'
import { buildDetail, ChaoxingSessionService } from '../../src/main/integrations/chaoxing/service'
import { isChaoxingLoginUrl } from '../../src/main/portal/url-anchor'
import {
  compressWeeks,
  lessonToSession,
  parseSchedulePayload,
  parseScheduleWeeksPayload,
  parseSectionTimes
} from '../../src/main/integrations/chaoxing/schedule'
import { semesterWeekOf, weekInSchedule } from '@shared/domain'

const COURSE_HTML = `
<ul class="course-list">
  <li>
    <a href="/visit/stucoursemiddle?courseid=1001&clazzid=2001&cpi=3001&ismooc2=1">
      <span class="course-name" title="数据结构">数据结构</span>
    </a>
    <p class="line2 color3" title="张老师">张老师</p>
  </li>
  <li>
    <a href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2002&cpi=3002">
      <span class="course-name" title="数据结构（二班）">数据结构（二班）</span>
    </a>
    <p class="line2 color3" title="李老师">李老师</p>
  </li>
  <li>
    <a href="/visit/stucoursemiddle?courseid=1001&clazzid=2001&cpi=3001">
      <span class="course-name" title="重复项">重复项</span>
    </a>
  </li>
</ul>`

describe('学习通页面解析', () => {
  it('根据 URL 与页面结构判断登录态', () => {
    expect(
      detectLoginState('https://passport2.chaoxing.com/login?refer=x', '<html>登录</html>').state
    ).toBe('logged_out')
    expect(
      detectLoginState(
        'https://i.chaoxing.com/base',
        '<div aria-label="账号：张三"></div><div id="frame_content"></div>'
      ).state
    ).toBe('authenticated')
    expect(detectLoginState('https://i.chaoxing.com/base', '<html>空页面</html>').state).toBe(
      'unknown'
    )
  })

  it('解析个人资料但不返回敏感字段', () => {
    const profile = parseProfile(`
      <span aria-label="账号：张三"></span>
      <span id="siteName" title="示例大学"></span>
      <script>var uid = '9988';</script>
      <script>var fid = '427';</script>`)
    expect(profile).toEqual({ name: '张三', school: '示例大学', uid: '9988', fid: '427' })
  })

  it('不会把非数字或显示名当作平台 UID', () => {
    const profile = parseProfile(`
      <span aria-label="账号：张三"></span>
      <script>var uid = 'zhangsan';</script>`)
    expect(profile.uid).toBeNull()
    expect(profile.name).toBe('张三')
  })

  it('从个人空间外壳解析课程 iframe 地址', () => {
    expect(
      parseCourseFrameUrl(
        '<iframe id="frame_content" src="https://mooc2-ans.chaoxing.com/visit/interaction?s=abc&amp;t=1"></iframe>'
      )
    ).toBe('https://mooc2-ans.chaoxing.com/visit/interaction?s=abc&t=1')
    expect(
      parseCourseFrameUrl(
        '<iframe src="https://mooc2-ans.chaoxing.com/x" name="frame_content"></iframe>'
      )
    ).toBe('https://mooc2-ans.chaoxing.com/x')
    expect(
      parseCourseFrameUrl('<iframe src="http://evil.example/x" id="frame_content"></iframe>')
    ).toBeNull()
    expect(
      parseCourseFrameUrl(
        '<iframe id="frame_content" src=""></iframe><iframe id="frame_content" src="https://mooc2-ans.chaoxing.com/visit/interaction?s=ok"></iframe>'
      )
    ).toBe('https://mooc2-ans.chaoxing.com/visit/interaction?s=ok')
    expect(parseCourseFrameUrl('<div id="frame_content"></div>')).toBeNull()
    expect(
      parseCourseFrameUrl(
        '<div dataurl="https://mooc2-ans.chaoxing.com/visit/interaction?s=from-dataurl"></div>'
      )
    ).toBe('https://mooc2-ans.chaoxing.com/visit/interaction?s=from-dataurl')
  })

  it('解析课程列表并按 courseId + clazzId 去重', () => {
    const courses = parseCourseList(COURSE_HTML)
    expect(courses).toHaveLength(2)
    expect(courses[0]).toEqual({
      courseId: '1001',
      clazzId: '2001',
      cpi: '3001',
      name: '数据结构',
      teacher: '张老师'
    })
    expect(courses[1]?.clazzId).toBe('2002')
    expect(courses[1]?.name).toBe('数据结构（二班）')
  })

  it('兼容隐藏域 name/value 的不同顺序', () => {
    expect(readHiddenValue('<input value="abc" name="enc" />', 'enc')).toBe('abc')
    expect(readHiddenValue('<input name="enc" value="xyz" />', 'enc')).toBe('xyz')
    expect(readHiddenValue('<input name="other" value="no" />', 'enc')).toBeNull()
  })

  it('解析作业列表、进度与详情链接', () => {
    const html = `
      <div class="progress"><span>2/5</span></div>
      <ul>
        <li onclick="goTask(this);" data="https%3A%2F%2Fmooc1.chaoxing.com%2Fmooc2%2Fwork%2FdoHomeWork%3FworkId%3D123%26answerId%3D456">
          <p class="overHidden2 fl">第一次作业</p>
          <p class="status fl">未提交</p>
        </li>
        <li onclick="goTask(this);" data="/mooc2/work/doHomeWork?workId=789">
          <p class="overHidden2 fl">第二次作业</p>
          <p class="status fl">已完成</p>
        </li>
      </ul>`
    const result = parseHomeworkList(html)
    expect(result.progress).toEqual({ done: 2, total: 5 })
    expect(result.items).toHaveLength(2)
    expect(result.items[0]?.externalId).toBe('123')
    expect(result.items[0]?.url).toContain('https://mooc1.chaoxing.com/')
    expect(result.items[1]?.externalId).toBe('789')
    expect(classifyHomeworkStatus(result.items[0]?.status ?? '')).toBe('not_submitted')
    expect(classifyHomeworkStatus(result.items[1]?.status ?? '')).toBe('done')
  })

  it('签名失效页抛出可识别错误，而不是返回空列表', () => {
    expect(() => parseHomeworkList('<html>没有此页面访问权限</html>')).toThrow(ChaoxingParseError)
    try {
      parseHomeworkList('<html>没有此页面访问权限</html>')
    } catch (error) {
      expect(error).toBeInstanceOf(ChaoxingParseError)
      expect((error as ChaoxingParseError).code).toBe('SIGNATURE_INVALID')
    }
  })

  it('解析作业详情中的标题、题量、满分与作答时间', () => {
    const html = `
      <div class="title">作业详情</div>
      <h1>第一章作业</h1>
      <div>题量：5</div>
      <div>满分：100</div>
      <div>作答时间: 11-20 08:00 至 11-27 23:59</div>`
    const detail = parseHomeworkDetail(html)
    expect(detail.title).toBe('第一章作业')
    expect(detail.questionCount).toBe(5)
    expect(detail.fullScore).toBe(100)
    expect(detail.deadlineText).toBe('11-27 23:59')
  })

  it('解析作业详情中的提交时间、成绩与教师批语', () => {
    const html = `
      <div>作业详情</div><h1>实验四</h1>
      <div>满分：100</div>
      <div>提交时间：2026-11-01 15:02</div>
      <div>得分：88</div>
      <div>教师批语：思路清晰，注意边界条件。</div>`
    const detail = parseHomeworkDetail(html)
    expect(detail.submittedAtText).toBe('2026-11-01 15:02')
    expect(detail.score).toBe('88')
    expect(detail.fullScore).toBe(100)
    expect(detail.teacherFeedback).toBe('思路清晰，注意边界条件。')
  })

  it('解析作业详情中的提交附件并去重', () => {
    const html = `
      <div class="attach" data="obj-1"><span class="dataName">实验报告.docx</span><span class="dataSize">20.79K</span></div>
      <iframe class="attach-iframe" objectid="obj-2" filename="截图.png" filesize="56B"></iframe>
      <iframe class="attach-iframe" objectid="obj-2" filename="截图.png" filesize="56B"></iframe>`
    const attachments = parseTaskAttachments(html)
    expect(attachments).toEqual([
      { name: '实验报告.docx', size: '20.79K', objectId: 'obj-1' },
      { name: '截图.png', size: '56B', objectId: 'obj-2' }
    ])
  })

  it('从未提交作业页提取编辑器附件和截止时间', () => {
    const detail = parseHomeworkDetail(`
      <h1>作业作答</h1><div>截止日期：2026-11-27 23:59</div>
      <textarea name='answer1'></textarea>
      <iframe class='ans-attach-online' data='{"objectid":"editor-file","name":"题目.pdf","size":12800}'></iframe>`)
    expect(detail.complete).toBe(true)
    expect(detail.deadlineText).toBe('2026-11-27 23:59')
    expect(detail.fields.attachments).toBe('present')
    expect(detail.attachments).toEqual([
      { name: '题目.pdf', size: '12.5K', objectId: 'editor-file' }
    ])
  })

  it('不完整详情保留明确读到的附件，其他字段保持 unread', () => {
    const detail = parseHomeworkDetail(`
      <div>得分：0</div><div>教师批语：无</div>
      <iframe data="{&quot;objectId&quot;:&quot;new-file&quot;,&quot;filename&quot;:&quot;练习.docx&quot;,&quot;size&quot;:&quot;3MB&quot;}"></iframe>`)
    expect(detail.complete).toBe(false)
    expect(detail.fields).toEqual({
      score: 'unread',
      fullScore: 'unread',
      teacherFeedback: 'unread',
      submittedAt: 'unread',
      deadline: 'unread',
      attachments: 'present',
      promptSummary: 'unread'
    })
    expect(detail.attachments).toEqual([{ name: '练习.docx', size: '3MB', objectId: 'new-file' }])
  })

  it('识别嵌套附件容器、下载事件和直接下载链接，并合并重复附件', () => {
    const html = `
      <div class='attachNew' data-objectid='nested-file'>
        <div class='icon'></div><div><span class='attachName'>项目 <b>说明</b>.pdf</span></div>
        <span class='fileSize'>42K</span>
      </div>
      <li class='attach_file' data='https://mooc1.chaoxing.com/' onclick="downloadFile('click-file')">
        <a>实验.zip</a>
      </li>
      <span class='attach-item' attr-objectid='inline-file' data-name='样例.txt' data-size='36B'></span>
      <a href='https://cs-ans.chaoxing.com/download/nested-file' title='项目 说明 .pdf'>下载</a>
      <a href='/ananas/status/status-file'>讲义.pdf</a>
      <a href='/work/resource?a=1&amp;objectId=query-file'>资料.pdf</a>
      <a objectid='direct-file'><span>附件.txt</span></a>
      <a href='/work/resource'>普通链接</a>`
    expect(parseTaskAttachments(html)).toEqual([
      { name: '项目 说明 .pdf', size: '42K', objectId: 'nested-file' },
      { name: '实验.zip', size: null, objectId: 'click-file' },
      { name: '样例.txt', size: '36B', objectId: 'inline-file' },
      { name: '讲义.pdf', size: null, objectId: 'status-file' },
      { name: '资料.pdf', size: null, objectId: 'query-file' },
      { name: '附件.txt', size: null, objectId: 'direct-file' }
    ])
  })

  it('附件解析保留文件类型对应名称，缺失大小时不伪造', () => {
    const attachments = parseTaskAttachments(
      '<iframe class="attach-iframe" objectid="obj-pdf" filename="课程讲义.pdf" filesize=""></iframe>'
    )
    expect(attachments).toEqual([{ name: '课程讲义.pdf', size: null, objectId: 'obj-pdf' }])
  })

  it('把无年份截止时间补齐到最接近当前时间的年份', () => {
    const now = new Date('2026-11-12T12:00:00+08:00')
    expect(resolveDeadline('11-27 23:59', now)).toBe('2026-11-27T15:59:00.000Z')
    expect(resolveDeadline('2026-03-01 08:00', now)).toBe('2026-03-01T00:00:00.000Z')
    expect(resolveDeadline('13-40 99:99', now)).toBeNull()
    expect(resolveDeadline(null, now)).toBeNull()
  })

  it('完整详情页只有明确空态才清空批语；附件还需独立完成证据', () => {
    const withoutEvidence = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div><div>得分：0</div><div>教师批语：暂无</div><div>附件：无</div>'
    )
    expect(withoutEvidence.complete).toBe(true)
    expect(withoutEvidence.fields.score).toBe('present')
    expect(withoutEvidence.score).toBe('0')
    expect(withoutEvidence.fields.teacherFeedback).toBe('confirmed_absent')
    // 页面完整不等于附件扫描完成：没有完成标记时保持 unread。
    expect(withoutEvidence.fields.attachments).toBe('unread')

    const withEvidence = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div><div>得分：0</div><div>教师批语：暂无</div>' +
        '<section data-loaded="true">附件：无</section>'
    )
    expect(withEvidence.fields.attachments).toBe('confirmed_absent')
  })

  it('附件区加载中时即使显示空占位也保持 unread', () => {
    for (const emptyText of ['—', '暂无', '无']) {
      const detail = parseHomeworkDetail(
        '<div>作业详情</div><div>题量：5</div>' +
          `<section aria-busy="true"><span>附件：</span><span>${emptyText}</span></section>`
      )
      expect(detail.complete).toBe(true)
      expect(detail.fields.attachments).toBe('unread')
    }
  })

  it('附件容器为空但没有完成标记时保持 unread', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div><div class="attach"></div>'
    )
    expect(detail.complete).toBe(true)
    expect(detail.fields.attachments).toBe('unread')
  })

  it('附件区明确完成且存在附件时返回 present', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div>' +
        '<section data-loaded="true"><div class="attach" data="obj-1">' +
        '<span class="dataName">实验报告.docx</span><span class="dataSize">20.79K</span></div></section>'
    )
    expect(detail.fields.attachments).toBe('present')
    expect(detail.attachments.map((item) => item.name)).toEqual(['实验报告.docx'])
  })

  it('附件区明确完成且明确为空时返回 confirmed_absent', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div>' +
        '<section aria-busy="false"><span>附件：</span><span>暂无附件</span></section>'
    )
    expect(detail.fields.attachments).toBe('confirmed_absent')
  })

  it('加载中、空占位和空附件容器都保持 unread', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div><div>满分：加载中</div><div>成绩：加载中</div><div>教师批语：</div><div class="attach"></div>'
    )
    expect(detail.complete).toBe(true)
    expect(detail.fields.fullScore).toBe('unread')
    expect(detail.fields.score).toBe('unread')
    expect(detail.fields.teacherFeedback).toBe('unread')
    expect(detail.fields.attachments).toBe('unread')
  })

  it('没有附件区时附件保持 unread，不把页面完整当成扫描完成', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div><div>满分：100</div><div>成绩：88</div>'
    )
    expect(detail.complete).toBe(true)
    expect(detail.fields.attachments).toBe('unread')
  })

  it('附件区忙碌而成绩区 data-loaded 时保持 unread（完成证据不能跨区域）', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div>' +
        '<div id="score" data-loaded="true"></div>' +
        '<section aria-busy="true">附件：—</section>'
    )
    expect(detail.complete).toBe(true)
    expect(detail.fields.attachments).toBe('unread')
  })

  it('附件容器结束后的外部 data-loaded 不能当作附件完成证据', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div>' +
        '<div class="attach">附件：无</div>' +
        '<div data-loaded="true"></div>'
    )
    expect(detail.complete).toBe(true)
    expect(detail.fields.attachments).toBe('unread')
  })

  it('附件区忙碌时即使显示暂无也保持 unread', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div>' +
        '<section aria-busy="true"><span>附件：</span><span>暂无</span></section>'
    )
    expect(detail.fields.attachments).toBe('unread')
  })

  it('嵌套容器中外部区域的 data-loaded 不影响内部忙碌的附件区', () => {
    const detail = parseHomeworkDetail(
      '<div>作业详情</div><div>题量：5</div>' +
        '<div data-loaded="true"><section class="attach-panel" aria-busy="true">附件：无</section></div>'
    )
    expect(detail.fields.attachments).toBe('unread')
  })

  it('不完整详情页的所有字段保持 unread，不把缺失当清空', () => {
    const detail = parseHomeworkDetail(
      '<div>得分：0</div><div>教师批语：</div><div class="attach"></div>'
    )
    expect(detail.complete).toBe(false)
    expect(detail.fields).toEqual({
      score: 'unread',
      fullScore: 'unread',
      teacherFeedback: 'unread',
      submittedAt: 'unread',
      deadline: 'unread',
      attachments: 'unread',
      promptSummary: 'unread'
    })
  })

  it('未知状态保持 unknown，不强行标记为未提交', () => {
    expect(classifyHomeworkStatus('')).toBe('unknown')
    expect(classifyHomeworkStatus('查看详情')).toBe('unknown')
    expect(classifyHomeworkStatus('已发布')).toBe('unknown')
    expect(classifyHomeworkStatus('待批阅')).toBe('pending_review')
    expect(classifyHomeworkStatus('已批阅')).toBe('reviewed')
    expect(classifyHomeworkStatus('已提交')).toBe('submitted')
  })

  it('互评作业：待互评是可执行待办，已互评/互评结束才算完成', () => {
    for (const raw of ['待互评', '未互评', '互评未完成', '去互评', '互评进行中']) {
      expect(classifyHomeworkStatus(raw)).toBe('not_submitted')
    }
    for (const raw of ['已互评', '互评已完成', '互评结束', '已完成互评']) {
      expect(classifyHomeworkStatus(raw)).toBe('done')
    }
    // 互评相关字样不应污染原有的批阅语义。
    expect(classifyHomeworkStatus('待批阅')).toBe('pending_review')
    expect(classifyHomeworkStatus('已批阅')).toBe('reviewed')
  })

  it('已过期/已截止/已关闭状态诚实归类为 not_submitted，并准确识别学习通作答是否关闭', () => {
    for (const raw of ['已过期', '已截止', '已关闭', '不可补交', '已超时']) {
      expect(classifyHomeworkStatus(raw)).toBe('not_submitted')
    }

    const now = new Date('2026-12-03T10:00:00.000Z')
    const pastDue = '2026-11-01T07:02:00.000Z'
    const futureDue = '2026-12-10T07:02:00.000Z'

    // /work/task 重定向到 /work/view 只读查看页且已过截止 → 已关闭作答
    expect(
      detectHomeworkSubmissionClosed({
        listStatus: '未交',
        finalUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=123',
        detailHtml: '<div>作业详情</div><div>题量：3</div><div>满分：100</div>',
        dueAt: pastDue,
        now
      })
    ).toBe(true)

    // 未来截止（未开始）即使落地 /work/view 也不误判为已截止关闭
    expect(
      detectHomeworkSubmissionClosed({
        listStatus: '未开始',
        finalUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=123',
        detailHtml: '<div>作业详情</div>',
        dueAt: futureDue,
        now
      })
    ).toBeUndefined()

    // 已逾期但教师开放补交（落地 /work/dowork 或存在提交表单）→ 仍可作答
    expect(
      detectHomeworkSubmissionClosed({
        listStatus: '未交',
        finalUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?workId=123',
        detailHtml: '<textarea name="answer1"></textarea><a class="btnBlueSubmit">提交</a>',
        dueAt: pastDue,
        now
      })
    ).toBe(false)

    // 列表明确写已过期/已截止 → 已关闭；标明允许补交 → 仍可作答
    expect(
      detectHomeworkSubmissionClosed({
        listStatus: '已过期',
        dueAt: pastDue,
        now
      })
    ).toBe(true)
    expect(
      detectHomeworkSubmissionClosed({
        listStatus: '逾期可补交',
        dueAt: pastDue,
        now
      })
    ).toBe(false)

    // 截止时间未知时保守返回 undefined，不猜测
    expect(
      detectHomeworkSubmissionClosed({
        listStatus: '未交',
        finalUrl: 'https://mooc1.chaoxing.com/mooc-ans/mooc2/work/view?workId=123',
        detailHtml: '<div>作业详情</div>',
        dueAt: UNKNOWN_DUE_AT,
        now
      })
    ).toBeUndefined()
  })

  it('只读识别安全验证与密码流程，并给出官方 Portal 手动处理指引', () => {
    const normal = detectSecurityChallenge(
      'https://i.chaoxing.com/base',
      '<div id="frame_content"></div><div>个人空间</div>'
    )
    expect(normal).toMatchObject({ challenged: false, kind: 'none', guidance: '' })

    const login = detectSecurityChallenge(
      'https://passport2.chaoxing.com/login',
      '<html>用户登录 <a>忘记密码</a></html>'
    )
    expect(login).toMatchObject({ challenged: false, kind: 'login_required' })
    expect(login.guidance).toContain('手动登录')

    const slider = detectSecurityChallenge(
      'https://mooc1.chaoxing.com/visit/stucoursemiddle',
      '<div class="nc-container">请拖动滑块完成验证</div>'
    )
    expect(slider).toMatchObject({ challenged: true, kind: 'slider_captcha' })
    expect(slider.guidance).toContain('官方 Portal')

    const antispider = detectSecurityChallenge(
      'https://mooc1.chaoxing.com/antispiderShowVerify',
      '<html>访问受限</html>'
    )
    expect(antispider).toMatchObject({ challenged: true, kind: 'slider_captcha' })

    const sms = detectSecurityChallenge(
      'https://passport2.chaoxing.com/login',
      '<div>为保障账号安全，请输入短信验证码</div>'
    )
    expect(sms).toMatchObject({ challenged: true, kind: 'sms_verification' })
    expect(sms.guidance).toContain('不会读取')

    const resetByUrl = detectSecurityChallenge(
      'https://passport2.chaoxing.com/findpassword',
      '<html>找回密码</html>'
    )
    expect(resetByUrl).toMatchObject({ challenged: true, kind: 'password_reset' })

    const resetByBody = detectSecurityChallenge(
      'https://passport2.chaoxing.com/login',
      '<html>重置密码 <input type="password" name="newPwd" placeholder="新密码" /></html>'
    )
    expect(resetByBody).toMatchObject({ challenged: true, kind: 'password_reset' })
  })
})

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: crypto.randomUUID(),
    title: '任务',
    description: '',
    courseId: null,
    priority: 'medium',
    kind: 'homework',
    status: 'todo',
    dueAt: UNKNOWN_DUE_AT,
    completedAt: null,
    source: 'manual',
    externalId: null,
    completionSource: null,
    sourceUpdatedAt: null,
    sourceUrl: null,
    manualFields: [],
    fieldSources: {},
    platformStatus: null,
    platformStatusKind: 'unknown',
    submittedAt: null,
    score: null,
    fullScore: null,
    teacherFeedback: null,
    attachments: [],
    createdAt: '2026-11-01T10:00:00+08:00',
    updatedAt: '2026-11-01T10:00:00+08:00',
    reminders: [],
    ...overrides
  }
}

describe('未知截止时间的领域处理', () => {
  it('哨兵值不计入逾期、不显示倒计时', () => {
    expect(isDueAtUnknown(UNKNOWN_DUE_AT)).toBe(true)
    expect(dueBucket(task())).toBe('upcoming')
    expect(formatRemainingCompact(UNKNOWN_DUE_AT)).toBe('截止时间待确认')
    const stats = computeTaskStats([task(), task({ dueAt: '2026-11-01T10:00:00+08:00' })])
    expect(stats.overdue).toBe(1)
  })
})

describe('学习通课程与任务落库', () => {
  it('同一课程不同教学班分别落库，重复同步只更新平台字段', () => {
    const store = new StudyNextStore(':memory:')
    try {
      const first = store.upsertProviderCourse({
        externalId: '1001:2001',
        name: '数据结构',
        teacher: '张老师',
        sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
      })
      expect(first.created).toBe(true)
      const second = store.upsertProviderCourse({
        externalId: '1001:2002',
        name: '数据结构（二班）',
        teacher: '李老师',
        sourceUrl: null
      })
      expect(second.created).toBe(true)
      expect(store.listCourses().filter((course) => course.source === 'chaoxing')).toHaveLength(2)

      store.setCourseFavorite(first.course.id, true)
      const updated = store.upsertProviderCourse({
        externalId: '1001:2001',
        name: '数据结构（修订）',
        teacher: '张老师',
        sourceUrl: null
      })
      expect(updated.created).toBe(false)
      expect(updated.course.name).toBe('数据结构（修订）')
      expect(updated.course.favorite).toBe(true)
    } finally {
      store.close()
    }
  })

  it('外部 ID 去重并同步平台状态与截止时间变化', () => {
    const store = new StudyNextStore(':memory:')
    try {
      const first = store.upsertImportedTask(
        {
          title: '第一次作业',
          description: '',
          courseId: null,
          priority: 'medium',
          kind: 'homework',
          dueAt: '2026-11-20T15:59:00.000Z',
          status: 'todo',
          reminderOffsets: [1440],
          sourceUrl: 'https://mooc1.chaoxing.com/mooc2/work/view?workId=1'
        },
        {
          externalId: 'course-1:work-1',
          source: 'chaoxing',
          platformStatus: '未提交',
          platformStatusKind: 'not_submitted'
        }
      )
      expect(first.action).toBe('created')
      expect(first.task.platformStatusKind).toBe('not_submitted')
      expect(first.task.sourceUrl).toBe('https://mooc1.chaoxing.com/mooc2/work/view?workId=1')

      const second = store.upsertImportedTask(
        {
          title: '第一次作业',
          description: '',
          courseId: null,
          priority: 'medium',
          kind: 'homework',
          dueAt: '2026-11-21T15:59:00.000Z',
          status: 'todo',
          reminderOffsets: [1440]
        },
        {
          externalId: 'course-1:work-1',
          source: 'chaoxing',
          platformStatus: '已提交',
          platformStatusKind: 'submitted'
        }
      )
      expect(second.action).toBe('updated')
      expect(second.deadlineChanged).toBe(true)
      expect(second.task.platformStatus).toBe('已提交')
      expect(second.task.platformStatusKind).toBe('submitted')
      expect(second.task.sourceUrl).toBe('https://mooc1.chaoxing.com/mooc2/work/view?workId=1')
      expect(
        store.listTasks().filter((item) => item.externalId === 'course-1:work-1')
      ).toHaveLength(1)
    } finally {
      store.close()
    }
  })
})

const AUTH_PROFILE = { name: '张三', school: '示例大学', uid: '1', fid: '427' }

function fakeAdapter(overrides: Partial<ChaoxingAdapterLike> = {}): ChaoxingAdapterLike {
  return {
    checkSession: async () => ({
      authState: 'authenticated',
      message: '已登录',
      profile: AUTH_PROFILE,
      httpStatus: 200,
      transport: 'session_fetch',
      cookieDomainCount: 2
    }),
    pull: async () => ({
      courses: [],
      tasks: [],
      errors: [],
      warnings: [],
      checkedAt: new Date().toISOString()
    }),
    ...overrides
  }
}

describe('学习通会话状态机', () => {
  it('未登录时明确返回 logged_out，而不是已认证', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          checkSession: async () => ({
            authState: 'logged_out',
            message: '请求被重定向到登录页',
            profile: { name: null, school: null, uid: null, fid: null },
            httpStatus: 200,
            transport: 'session_fetch',
            cookieDomainCount: 0
          })
        })
      )
      const status = await service.check()
      expect(status.authState).toBe('logged_out')
      expect(status.connection).toBe('web_session')
      expect(status.transport).toBe('session_fetch')
    } finally {
      store.close()
    }
  })

  it('从 authenticated 变为登出时标记 expired', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      let loggedIn = true
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          checkSession: async () => ({
            authState: loggedIn ? 'authenticated' : 'logged_out',
            message: '探测结果',
            profile: loggedIn ? AUTH_PROFILE : { name: null, school: null, uid: null, fid: null },
            httpStatus: 200,
            transport: 'session_fetch',
            cookieDomainCount: loggedIn ? 2 : 0
          })
        })
      )
      expect((await service.check()).authState).toBe('authenticated')
      loggedIn = false
      const expired = await service.check()
      expect(expired.authState).toBe('expired')
      expect(expired.displayName).toBe('张三')
    } finally {
      store.close()
    }
  })

  it('同步未登录时记录 not_configured，且不影响本地已有数据', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const before = store.listTasks().length
      const outcomes: string[] = []
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () => {
            throw new ChaoxingAccessError('NOT_LOGGED_IN', '登录页')
          }
        }),
        (outcome) => outcomes.push(outcome.state)
      )
      const status = await service.sync()
      expect(status.authState).toBe('logged_out')
      expect(outcomes).toEqual(['not_configured'])
      expect(store.listTasks()).toHaveLength(before)
      expect(status.lastSyncAt).toBeNull()
    } finally {
      store.close()
    }
  })

  it('安全验证页立即停止并提示本人处理', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () => {
            throw new ChaoxingAccessError('BLOCKED', '检测到 9010')
          }
        })
      )
      const status = await service.sync()
      expect(status.message).toContain('安全验证')
      expect(status.detail).toContain('9010')
    } finally {
      store.close()
    }
  })

  it('BLOCKED 捕获并持久化 challengeUrl，check 通过不抹掉，成功同步后清空', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const challengeUrl = 'https://mooc1.chaoxing.com/antispiderShowVerify.ac?courseid=1'
      let pullShouldBlock = true
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          checkSession: async () => ({
            authState: 'authenticated',
            message: '已登录',
            profile: AUTH_PROFILE,
            httpStatus: 200,
            transport: 'session_fetch',
            cookieDomainCount: 2
          }),
          pull: async () => {
            if (pullShouldBlock) {
              throw new ChaoxingAccessError('BLOCKED', '学习通返回安全验证页', challengeUrl)
            }
            return {
              courses: [],
              tasks: [],
              errors: [],
              warnings: [],
              checkedAt: new Date().toISOString()
            }
          }
        })
      )
      const failed = await service.sync()
      expect(failed.message).toContain('安全验证')
      expect(failed.challengeUrl).toBe(challengeUrl)
      expect(new ChaoxingSessionService(store, fakeAdapter()).getStatus().challengeUrl).toBe(
        challengeUrl
      )

      const checked = await service.check()
      expect(checked.authState).toBe('authenticated')
      expect(checked.challengeUrl).toBe(challengeUrl)
      expect(new ChaoxingSessionService(store, fakeAdapter()).getStatus().challengeUrl).toBe(
        challengeUrl
      )

      pullShouldBlock = false
      const recovered = await service.sync(true)
      expect(recovered.challengeUrl).toBeNull()
      expect(new ChaoxingSessionService(store, fakeAdapter()).getStatus().challengeUrl).toBeNull()
    } finally {
      store.close()
    }
  })

  it('check() 遇到 BLOCKED 时记录验证地址并持久化', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const challengeUrl = 'https://mooc1.chaoxing.com/antispiderShowVerify'
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          checkSession: async () => {
            throw new ChaoxingAccessError('BLOCKED', '学习通返回安全验证页', challengeUrl)
          }
        })
      )
      const status = await service.check()
      expect(status.message).toContain('安全验证')
      expect(status.challengeUrl).toBe(challengeUrl)
      expect(new ChaoxingSessionService(store, fakeAdapter()).getStatus().challengeUrl).toBe(
        challengeUrl
      )
    } finally {
      store.close()
    }
  })

  it('单课程重试 BLOCKED 时保存并持久化 challengeUrl，重置会话后清空', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const { course } = store.upsertProviderCourse(
        {
          externalId: '1001:2001',
          name: '数据结构',
          teacher: '张老师',
          schedule: [],
          sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
        },
        'chaoxing'
      )
      const challengeUrl = 'https://mooc2-ans.chaoxing.com/antispiderShowVerify'
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pullCourse: async () => {
            throw new ChaoxingAccessError('BLOCKED', '学习通返回安全验证页', challengeUrl)
          }
        })
      )
      await expect(service.retryCourse(course.id)).rejects.toThrow('安全验证')
      expect(service.getStatus().challengeUrl).toBe(challengeUrl)
      expect(new ChaoxingSessionService(store, fakeAdapter()).getStatus().challengeUrl).toBe(
        challengeUrl
      )

      service.beginSessionReset()
      expect(service.getStatus().challengeUrl).toBeNull()
      expect(new ChaoxingSessionService(store, fakeAdapter()).getStatus().challengeUrl).toBeNull()
    } finally {
      store.close()
    }
  })

  it('单课程重试失败时抛出明确错误且不宣称同步成功', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const { course } = store.upsertProviderCourse(
        {
          externalId: '1001:2001',
          name: '数据结构',
          teacher: '张老师',
          schedule: [],
          sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
        },
        'chaoxing'
      )
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pullCourse: async () => {
            throw new ChaoxingAccessError('NETWORK', '网络失败')
          }
        })
      )
      await expect(service.retryCourse(course.id)).rejects.toThrow('课程重试失败')
    } finally {
      store.close()
    }
  })

  it('真实切换入口会失效正在进行的课程重试，旧结果不写库也不发事件', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const { course } = store.upsertProviderCourse(
        {
          externalId: '1001:2001',
          name: '并发测试课程',
          teacher: '张老师',
          schedule: [],
          sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
        },
        'chaoxing'
      )
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const outcomes: string[] = []
      const result: ChaoxingPullResult = {
        courses: [
          {
            externalId: '1001:2001',
            courseId: '1001',
            clazzId: '2001',
            cpi: '3001',
            name: '并发测试课程',
            teacher: '张老师',
            schedule: [],
            sourceUrl: course.sourceUrl ?? ''
          }
        ],
        tasks: [
          {
            externalId: '1001:2001:task-new',
            title: '不允许写入的旧任务',
            description: '',
            courseExternalId: '1001:2001',
            dueAt: '2026-12-10T12:00:00.000Z',
            platformStatus: '未提交',
            platformStatusKind: 'not_submitted',
            sourceUrl: null,
            submittedAt: null,
            score: null,
            fullScore: null,
            teacherFeedback: null,
            attachments: [],
            detailRead: true
          }
        ],
        errors: [],
        warnings: [],
        checkedAt: new Date().toISOString()
      }
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pullCourse: async () => {
            await gate
            return result
          }
        }),
        (outcome) => outcomes.push(outcome.state)
      )
      const retry = service.retryCourse(course.id)
      await new Promise((resolve) => setTimeout(resolve, 0))

      service.resetForAccountSwitch()
      release()
      const final = await retry
      expect(store.listTasks().some((task) => task.title === '不允许写入的旧任务')).toBe(false)
      expect(outcomes).toHaveLength(0)
      expect(final.authState).toBe('logged_out')
    } finally {
      store.close()
    }
  })

  it('同步成功后写入课程与作业，并记录最近成功时间', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const checkedAt = new Date().toISOString()
      const result: ChaoxingPullResult = {
        courses: [
          {
            externalId: '1001:2001',
            courseId: '1001',
            clazzId: '2001',
            cpi: '3001',
            name: '数据结构',
            teacher: '张老师',
            schedule: [],
            sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
          }
        ],
        tasks: [
          {
            externalId: '1001:2001:work-1',
            title: '第一次作业',
            description: '',
            courseExternalId: '1001:2001',
            dueAt: '2026-11-20T15:59:00.000Z',
            platformStatus: '未提交',
            platformStatusKind: 'not_submitted',
            sourceUrl: null,
            submittedAt: null,
            score: null,
            fullScore: null,
            teacherFeedback: null,
            attachments: []
          }
        ],
        errors: [],
        warnings: [],
        checkedAt
      }
      const service = new ChaoxingSessionService(store, fakeAdapter({ pull: async () => result }))
      const status = await service.sync()
      expect(status.authState).toBe('authenticated')
      expect(status.syncedCourses).toBe(1)
      expect(status.syncedTasks).toBe(1)
      expect(status.lastSyncAt).not.toBeNull()
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.platformStatusKind).toBe('not_submitted')
      expect(task?.dueAt).toBe('2026-11-20T15:59:00.000Z')
    } finally {
      store.close()
    }
  })

  it('任务点总数未知时不物理删除已有学习点', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const { course } = store.upsertProviderCourse(
        {
          externalId: '1001:2001',
          name: '数据结构',
          teacher: '张老师',
          schedule: [],
          sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
        },
        'chaoxing'
      )
      const chapter = store.upsertSnapshotChapter(
        {
          courseId: course.id,
          externalId: '1001:2001:ch:1',
          title: '第一章',
          sortOrder: 0,
          progress: 0
        },
        'chaoxing'
      ).chapter
      store.upsertSnapshotPoint(
        {
          chapterId: chapter.id,
          courseId: course.id,
          externalId: '1001:2001:point-1',
          title: '已有学习点',
          kind: 'reading',
          completed: true,
          durationMinutes: null,
          sortOrder: 0
        },
        'chaoxing'
      )
      const result: ChaoxingPullResult = {
        courses: [
          {
            externalId: '1001:2001',
            courseId: '1001',
            clazzId: '2001',
            cpi: '3001',
            name: '数据结构',
            teacher: '张老师',
            schedule: [],
            sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
          }
        ],
        tasks: [],
        chapters: [
          {
            courseExternalId: '1001:2001',
            sourceUrl: null,
            chapters: [
              {
                externalId: '1001:2001:ch:1',
                title: '第一章',
                sortOrder: 0,
                progress: 0,
                contentSections: [],
                sections: []
              }
            ],
            done: 0,
            total: null
          }
        ],
        errors: [],
        warnings: [],
        checkedAt: new Date().toISOString()
      }
      const service = new ChaoxingSessionService(store, fakeAdapter({ pull: async () => result }))
      await service.sync(true)
      expect(
        store.listStudyPoints().some((point) => point.externalId === '1001:2001:point-1')
      ).toBe(true)
    } finally {
      store.close()
    }
  })

  it('reports a 61-course pull as partial without advancing the last complete sync', async () => {
    const store = new StudyNextStore(':memory:')
    let courseCount = 1
    const adapter = new ChaoxingSessionAdapter({
      countCookieDomains: async () => 1,
      request: async ({ url }) => {
        const path = new URL(url).pathname
        let body = ''
        if (path === '/base') body = '<div id="frame_content"></div><div>个人空间</div>'
        else if (path.endsWith('/courses/list')) {
          const rows = Array.from(
            { length: courseCount },
            (_, i) =>
              `<li><a href="/visit/stucoursemiddle?courseid=${1000 + i}&clazzid=2001&cpi=3001">
              <span class="course-name" title="课程 ${i}">课程 ${i}</span>
            </a></li>`
          )
          body = `<ul class="course-list">${rows.join('')}</ul>`
        } else if (path.endsWith('/stucoursemiddle')) body = '<input name="enc" value="fixture">'
        else if (path.endsWith('/studentcourse')) body = '暂无章节'
        else if (path.endsWith('/stu-datalist')) body = '暂无资料'
        else if (path.endsWith('/examlist')) body = '暂无符合条件的考试'
        else if (path.endsWith('/getNoticeList')) body = JSON.stringify({ notices: { list: [] } })
        else if (path.endsWith('/getMyLessons')) {
          body = JSON.stringify({
            result: 1,
            data: { curriculum: { maxWeek: 1 }, lessonArray: [] }
          })
        }
        return { status: 200, finalUrl: url, body, transport: 'session_fetch' }
      }
    })
    const service = new ChaoxingSessionService(store, adapter)
    try {
      vi.setSystemTime(new Date('2026-12-10T00:00:00Z'))
      const complete = await service.sync(true)
      expect(complete).toMatchObject({ lastOutcome: 'success', syncedCourses: 1, detail: null })
      courseCount = 61
      vi.setSystemTime(new Date('2026-12-11T00:00:00Z'))
      const partial = await service.sync(true)
      expect(partial).toMatchObject({
        lastOutcome: 'partial',
        lastOperationState: 'partial',
        syncedCourses: 60,
        lastCompleteSyncAt: complete.lastCompleteSyncAt,
        detail: expect.stringContaining(
          '课程总数（61 门）超出单次同步上限（60 门），其余 1 门课程未刷新'
        )
      })
      expect(partial.lastSyncAt).not.toBe(complete.lastSyncAt)
    } finally {
      vi.useRealTimers()
      store.close()
    }
  })

  it('持久化部分同步结果，重启后不会丢失 lastOutcome', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () => ({
            courses: [],
            tasks: [],
            errors: ['通知读取失败'],
            warnings: [],
            checkedAt: new Date().toISOString()
          })
        })
      )
      const first = await service.sync(true)
      expect(first.lastOutcome).toBe('partial')
      expect(first.lastCompleteSyncAt).toBeNull()
      expect(first.lastOutcomeMessage).toContain('部分数据读取失败')

      const restored = new ChaoxingSessionService(store, fakeAdapter())
      expect(restored.getStatus().lastOutcome).toBe('partial')
      expect(restored.getStatus().lastCompleteSyncAt).toBeNull()
    } finally {
      store.close()
    }
  })

  it('完整成功后记录 lastCompleteSyncAt；失败保留上一次完整成功时间', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      let fail = false
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () => {
            if (fail) throw new Error('network down')
            return {
              courses: [],
              tasks: [],
              errors: [],
              warnings: [],
              checkedAt: new Date().toISOString()
            }
          }
        })
      )
      const success = await service.sync(true)
      expect(success.lastOutcome).toBe('success')
      expect(success.lastCompleteSyncAt).not.toBeNull()
      const completedAt = success.lastCompleteSyncAt
      fail = true
      const failure = await service.sync(true)
      expect(failure.lastOutcome).toBe('failure')
      expect(failure.lastCompleteSyncAt).toBe(completedAt)
      expect(failure.lastSyncAt).toBe(success.lastSyncAt)
    } finally {
      store.close()
    }
  })

  it('单课程重试只更新该课程，不伪装成全量同步', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const result: ChaoxingPullResult = {
        courses: [
          {
            externalId: '1001:2001',
            courseId: '1001',
            clazzId: '2001',
            cpi: '3001',
            name: '数据结构',
            teacher: '张老师',
            schedule: [],
            sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
          }
        ],
        tasks: [],
        errors: [],
        warnings: [],
        checkedAt: new Date().toISOString()
      }
      const outcomes: string[] = []
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () => result,
          pullCourse: async () => result
        }),
        (outcome) => outcomes.push(outcome.state)
      )
      const first = await service.sync(true)
      const fullSyncAt = first.lastSyncAt
      expect(fullSyncAt).not.toBeNull()
      const course = store.listCourses()[0]
      expect(course).toBeTruthy()
      const retry = await service.retryCourse(course!.id)
      expect(retry.message).toContain('课程重试完成')
      expect(retry.lastSyncAt).toBe(fullSyncAt)
      // 局部重试不更新全局同步状态。
      expect(outcomes).toEqual(['success'])
    } finally {
      store.close()
    }
  })

  it('详情读取失败时不覆盖已有截止时间、成绩、批语与附件，待审核不标为本地完成', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const base = {
        courses: [
          {
            externalId: '1001:2001',
            courseId: '1001',
            clazzId: '2001',
            cpi: '3001',
            name: '数据结构',
            teacher: '张老师',
            schedule: [],
            sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
          }
        ],
        errors: [],
        warnings: [],
        checkedAt: new Date().toISOString()
      }
      let result: ChaoxingPullResult = {
        ...base,
        tasks: [
          {
            externalId: '1001:2001:work-1',
            title: '第一次作业',
            description: '学习通作业',
            courseExternalId: '1001:2001',
            dueAt: '2026-11-20T15:59:00.000Z',
            platformStatus: '已批阅',
            platformStatusKind: 'reviewed',
            sourceUrl: 'https://mooc1.chaoxing.com/mooc2/work/view?workId=1',
            submittedAt: '2026-11-01T08:00:00.000Z',
            score: '95',
            fullScore: '100',
            teacherFeedback: '完成得很好',
            attachments: [{ name: '实验报告.pdf', size: '12KB', objectId: 'file-1' }],
            detailRead: true
          }
        ]
      }
      const service = new ChaoxingSessionService(store, fakeAdapter({ pull: async () => result }))
      await service.sync(true)
      result = {
        ...base,
        tasks: [
          {
            externalId: '1001:2001:work-1',
            title: '第一次作业',
            description: '学习通作业 · 截止时间待确认',
            courseExternalId: '1001:2001',
            dueAt: UNKNOWN_DUE_AT,
            platformStatus: '待批阅',
            platformStatusKind: 'pending_review',
            sourceUrl: 'https://mooc1.chaoxing.com/mooc2/work/view?workId=1',
            submittedAt: null,
            score: null,
            fullScore: null,
            teacherFeedback: null,
            attachments: [],
            detailRead: false
          }
        ]
      }
      await service.sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.dueAt).toBe('2026-11-20T15:59:00.000Z')
      expect(task?.score).toBe('95')
      expect(task?.fullScore).toBe('100')
      expect(task?.teacherFeedback).toBe('完成得很好')
      expect(task?.attachments).toHaveLength(1)
      expect(task?.sourceUrl).toBe('https://mooc1.chaoxing.com/mooc2/work/view?workId=1')
      expect(task?.platformStatusKind).toBe('pending_review')
      expect(task?.status).toBe('todo')

      result = {
        ...base,
        tasks: [
          {
            ...result.tasks[0]!,
            description: '',
            dueAt: UNKNOWN_DUE_AT,
            detailRead: true
          }
        ]
      }
      await service.sync(true)
      const taskAfterPartialDetail = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(taskAfterPartialDetail?.dueAt).toBe('2026-11-20T15:59:00.000Z')
      expect(taskAfterPartialDetail?.description).toBe('学习通作业')
    } finally {
      store.close()
    }
  })

  it('5 分钟内重复同步使用短期缓存，force 可强制刷新', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      let pulls = 0
      const result: ChaoxingPullResult = {
        courses: [],
        tasks: [],
        errors: [],
        warnings: [],
        checkedAt: new Date().toISOString()
      }
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () => {
            pulls += 1
            return result
          }
        })
      )
      await service.sync()
      const cached = await service.sync()
      expect(cached.message).toContain('短期缓存')
      expect(pulls).toBe(1)
      await service.sync(true)
      expect(pulls).toBe(2)
    } finally {
      store.close()
    }
  })
})

describe('学习通登录页识别', () => {
  it('只在官方 passport 登录页匹配', () => {
    expect(isChaoxingLoginUrl('https://passport2.chaoxing.com/login?fid=0')).toBe(true)
    expect(isChaoxingLoginUrl('https://i.chaoxing.com/base')).toBe(false)
    expect(isChaoxingLoginUrl('https://evil.example.com/login')).toBe(false)
    expect(isChaoxingLoginUrl('http://passport2.chaoxing.com/login')).toBe(false)
  })
})

describe('学习通课表解析', () => {
  it('解析学期锚点、节次表和课程节次', () => {
    const payload = parseSchedulePayload({
      result: 1,
      data: {
        curriculum: {
          maxWeek: 16,
          currentWeek: 10,
          firstWeekDate: Date.UTC(2026, 7, 30, 16),
          lessonTimeConfigArray: ['8:00-8:50', '9:00-9:50', '10:00-10:50']
        },
        lessonArray: [
          {
            lessonId: 9001,
            name: '高等数学Ⅰ（上）',
            teacherName: '李老师',
            location: '博学楼 201',
            dayOfWeek: 2,
            beginNumber: 1,
            length: 2
          }
        ]
      }
    })
    expect(payload.semesterStart).toBe('2026-08-31')
    expect(payload.maxWeek).toBe(16)
    expect(payload.sections[0]).toEqual({ start: '08:00', end: '08:50' })
    expect(payload.lessons).toHaveLength(1)
    expect(payload.lessons[0]?.dayOfWeek).toBe(2)
  })

  it('把课表页逐周返回的 JSON 合并为同一门课的周次', () => {
    const schedule = parseScheduleWeeksPayload(
      JSON.stringify({
        curriculum: {
          maxWeek: 16,
          currentWeek: 11,
          firstWeekDate: Date.UTC(2026, 7, 30, 16),
          lessonTimeConfigArray: ['8:00-8:50', '9:00-9:50']
        },
        weeks: [
          {
            week: 1,
            lessons: [
              {
                lessonId: 9001,
                name: '高等数学Ⅰ（上）',
                teacherName: '李老师',
                location: '博学楼 201',
                dayOfWeek: 2,
                beginNumber: 1,
                length: 2
              }
            ]
          },
          {
            week: 2,
            lessons: [
              {
                lessonId: 9001,
                name: '高等数学Ⅰ（上）',
                teacherName: '李老师',
                location: '博学楼 201',
                dayOfWeek: 2,
                beginNumber: 1,
                length: 2
              }
            ]
          },
          {
            week: 3,
            lessons: [
              {
                lessonId: 9001,
                name: '高等数学Ⅰ（上）',
                teacherName: '李老师',
                location: '博学楼 201',
                dayOfWeek: 2,
                beginNumber: 1,
                length: 2
              }
            ]
          }
        ]
      })
    )
    expect(schedule.semesterStart).toBe('2026-08-31')
    expect(schedule.maxWeek).toBe(16)
    expect(schedule.lessons).toHaveLength(1)
    expect(schedule.lessons[0]?.weekNumbers).toEqual([1, 2, 3])
    expect(schedule.lessons[0]?.weeks).toBe('1-3')
  })

  it('把节次映射为起止时间，并压缩周次', () => {
    const sections = parseSectionTimes(['8:00-8:50', '9:00-9:50', '10:00-10:50'])
    const session = lessonToSession(
      {
        lessonId: '9001',
        name: '高等数学',
        teacherName: '李老师',
        location: '博学楼 201',
        dayOfWeek: 2,
        beginNumber: 1,
        length: 2,
        weeks: '',
        courseId: null,
        weekNumbers: [1, 2, 3, 5, 8, 9]
      },
      sections
    )
    expect(session).toMatchObject({
      weekday: 2,
      startTime: '08:00',
      endTime: '09:50',
      location: '博学楼 201',
      weeks: '1-3,5,8-9'
    })
    expect(compressWeeks([1, 2, 3, 5, 8, 9])).toBe('1-3,5,8-9')
  })

  it('解析章节目录、二级小节与任务点状态', () => {
    const html = `
      <div class="progress">已完成任务点: <span>3</span>/7</div>
      <div class="catalog_num fl"><span><i><em>1</em></i></span></div>
      <div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="第一章 绪论">第一章 绪论</span></a></div>
      <div class="chapter_item" title="1.1 课程介绍"><span class="catalog_sbar">1.1</span><i class="icon_yiwanc"></i></div>
      <div class="chapter_item" title="1.2 学习要求"><span class="catalog_sbar">1.2</span><span class="catalog_points_yi">2</span></div>
      <div class="catalog_num fl"><span><i><em>2</em></i></span></div>
      <div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="第二章 基础">第二章 基础</span></a></div>
      <div class="chapter_item" title="2.1 基本概念"><span class="catalog_sbar">2.1</span><i class="icon_yiwanc"></i></div>
      <div class="chapter_item" title="2.2 暂未开放"><span class="catalog_sbar">2.2</span>暂未开放</div>
    `
    const parsed = parseChapterList(html)
    expect(parsed.done).toBe(3)
    expect(parsed.total).toBe(7)
    expect(parsed.chapters).toHaveLength(2)
    expect(parsed.chapters[0]?.title).toBe('第一章 绪论')
    expect(parsed.chapters[0]?.sections).toHaveLength(2)
    expect(parsed.chapters[0]?.sections[0]?.completed).toBe(true)
    expect(parsed.chapters[0]?.sections[1]?.pendingCount).toBe(2)
    expect(parsed.chapters[1]?.sections[1]?.locked).toBe(true)
  })

  it('章节页没有节点时返回空目录', () => {
    expect(parseChapterList('<div>暂无章节</div>')).toEqual({
      chapters: [],
      done: 0,
      total: null,
      sourceUrl: null,
      enc: null
    })
  })

  it('章节页缺少任务点总数标记时返回未知而不是明确的 0', () => {
    const parsed = parseChapterList(
      '<div class="catalog_num fl"><span><i><em>1</em></i></span></div>' +
        '<div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="第一章"></span></a></div>' +
        '<div class="chapter_item" title="1.1 课程介绍"><span class="catalog_sbar">1.1</span></div>'
    )
    expect(parsed.total).toBeNull()
  })

  it('解析章节页 iframe 的真实地址标记', () => {
    const html =
      '<div data-studynext-chapter-url="https%3A%2F%2Fmooc2-ans.chaoxing.com%2Fstudentcourse%3Fcourseid%3D1%26clazzid%3D2"></div>' +
      '<div class="catalog_num fl"><span><i><em>1</em></i></span></div>' +
      '<div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="第一章"></span></a></div>'
    expect(parseChapterList(html).sourceUrl).toBe(
      'https://mooc2-ans.chaoxing.com/studentcourse?courseid=1&clazzid=2'
    )
  })

  it('parses escaped brackets and quotes, top-level object IDs and original file types', () => {
    const name = 'slides ] [ "quote".pptx'
    const html = JSON.stringify({
      attachments: [
        {
          objectid: '  top-id  ',
          property: {
            name,
            src: 'https://p.ananas.chaoxing.com/star3/origin/preview.pdf',
            type: '.pptx',
            objectid: ' '
          }
        },
        { objectId: 'other-id', property: { name: 'manual.pdf' } }
      ]
    })
    expect(parseKnowledgeCardResources(html)).toMatchObject([
      { objectId: 'top-id', name, type: '.pptx' },
      { objectId: 'other-id', name: 'manual.pdf', type: '.pdf', url: null }
    ])
  })

  it('解析章节小节 ID 与 knowledge/cards 内的附件', () => {
    const chapterHtml =
      '<div class="progress">已完成任务点: <span>0</span>/0</div>' +
      '<script>function toOld(){var enc = "abc123";}</script>' +
      '<div class="catalog_num fl"><span><i><em>1</em></i></span></div>' +
      '<div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="第一章"></span></a></div>' +
      '<div class="chapter_item" title="1.1 课程介绍" onclick="toOld(\'1001\', \'2002\', \'3003\',0)"><span class="catalog_sbar">1.1</span></div>'
    const parsed = parseChapterList(chapterHtml)
    expect(parsed.enc).toBe('abc123')
    expect(parsed.total).toBe(0)
    expect(parsed.chapters[0]?.sections[0]?.chapterId).toBe('2002')

    const cardsHtml =
      '<script>mArg = {"attachments":[{"property":{"module":"downloadfile","name":"Anaconda.exe","hsize":"1.02 GB","type":".exe","src":"https://p.ananas.chaoxing.com/star3/origin/a.exe","objectid":"a"}},{"property":{"module":"insertdoc","name":"讲义.pdf","hsize":"1.21 MB","type":".pdf","objectid":"b"}}]}</script>'
    expect(parseKnowledgeCardResources(cardsHtml)).toEqual([
      {
        name: 'Anaconda.exe',
        size: '1.02 GB',
        type: '.exe',
        url: 'https://p.ananas.chaoxing.com/star3/origin/a.exe',
        objectId: 'a'
      },
      {
        name: '讲义.pdf',
        size: '1.21 MB',
        type: '.pdf',
        url: null,
        objectId: 'b'
      }
    ])
  })

  it('解析通知列表并保留未读状态与课程归属', () => {
    const raw = JSON.stringify({
      status: true,
      notices: {
        list: [
          {
            uuid: '$CACG$notice-1',
            title: '作业:《程序设计基础》实验4',
            content: '课程名称：程序设计基础\r作业名称：实验4',
            createrName: '学习通知',
            sendTime: '2026-11-12 08:25:57',
            isread: 0,
            receiverArray: [{ name: '程序设计基础-26计算机1班(实验班)' }],
            attachment: JSON.stringify([
              { att_web: { url: 'https://mooc1-api.chaoxing.com/examApi/intoexamorwork?x=1' } }
            ])
          },
          {
            uuid: '$CACG$notice-2',
            title: '系统维护通知',
            content: '',
            rtf_content: '<p>今晚 23:00 维护</p>',
            sendTime: '2026-11-11 10:00:00',
            isread: 1
          }
        ]
      }
    })
    const parsed = parseNoticeList(raw)
    expect(parsed).toHaveLength(2)
    expect(parsed[0]?.read).toBe(false)
    expect(parsed[0]?.courseName).toContain('程序设计基础')
    expect(parsed[0]?.url).toContain('intoexamorwork')
    expect(parsed[1]?.body).toBe('今晚 23:00 维护')
    expect(parsed[1]?.courseName).toBeNull()
    expect(parseNoticeList('not-json')).toEqual([])
  })

  it('系统学习提醒不把收件同学姓名当成课程名，并优先提取正文课程名称', () => {
    const raw = JSON.stringify({
      status: true,
      notices: {
        list: [
          {
            uuid: '$CACG$reminder-1',
            title: '作业结束提醒',
            content:
              '课程名称: 计算机科学与技术专业导论 作业名称: 作业3 你的作业还有24个小时就要结束，请尽快作答',
            createrName: '学习通知',
            sendTime: '2026-11-22 08:01:00',
            isread: 1,
            receiverArray: [{ name: '张明' }]
          },
          {
            uuid: '$CACG$reminder-2',
            title: '章节测验督促通知',
            content:
              '课程名称: 思想道德与法治 章节测验督促通知: 4.1 章节测试 测验名称: 章节测验 你还有未完成的章节测验，请尽快作答提交',
            createrName: '学习通知',
            sendTime: '2026-11-19 14:43:00',
            isread: 1,
            receiverArray: [{ name: '林远' }]
          },
          {
            uuid: '$CACG$reminder-3',
            title: '作业结束提醒',
            content: '你的作业即将截止，请尽快提交',
            createrName: '学习通知',
            sendTime: '2026-11-18 09:00:00',
            isread: 0,
            receiverArray: [{ name: '张明' }, { name: '林远' }]
          },
          {
            uuid: '$CACG$manual-1',
            title: '实验课地点调整',
            content: '本周四实验课改为机房 302',
            createrName: '李老师',
            sendTime: '2026-11-17 18:00:00',
            isread: 0,
            receiverArray: [{ name: '程序设计基础-26计算机1班(实验班)' }]
          }
        ]
      }
    })
    const parsed = parseNoticeList(raw)
    expect(parsed).toHaveLength(4)
    expect(parsed[0]?.courseName).toBe('计算机科学与技术专业导论')
    expect(parsed[0]?.sender).toBe('学习通知')
    expect(parsed[1]?.courseName).toBe('思想道德与法治')
    expect(parsed[1]?.sender).toBe('学习通知')
    expect(parsed[2]?.courseName).toBeNull()
    expect(parsed[2]?.category).toBe('notice')
    expect(parsed[3]?.courseName).toBe('程序设计基础-26计算机1班(实验班)')
    expect(parsed[3]?.sender).toBe('李老师')
  })

  it('读取本地历史通知时自动纠正旧版误存为同学姓名的课程归属', () => {
    const dbPath = join(tmpdir(), `studynext-notice-heal-${Date.now()}-${Math.random()}.db`)
    const store = new StudyNextStore(dbPath)
    try {
      store.upsertProviderCourse(
        {
          externalId: 'c-intro',
          name: '计算机科学与技术专业导论',
          teacher: '张教授',
          sourceUrl: 'https://mooc2-ans.chaoxing.com/course/1'
        },
        'chaoxing'
      )
      store.upsertProviderNotice(
        {
          externalId: 'legacy-notice-1',
          title: '作业结束提醒',
          body: '课程名称: 计算机科学与技术专业导论 作业名称: 作业3 你的作业还有24个小时就要结束，请尽快作答',
          category: 'course',
          sender: '学习通知',
          courseName: '张明',
          publishedAt: '2026-11-22T00:01:00.000Z',
          read: true
        },
        'chaoxing'
      )
      store.upsertProviderNotice(
        {
          externalId: 'legacy-notice-2',
          title: '章节测验督促通知',
          body: '你还有未完成的章节测验，请尽快作答提交',
          category: 'course',
          sender: '学习通知',
          courseName: '林远',
          publishedAt: '2026-11-19T06:43:00.000Z',
          read: true
        },
        'chaoxing'
      )

      const notices = store.listNotices()
      expect(notices[0]?.courseName).toBe('计算机科学与技术专业导论')
      expect(notices[0]?.category).toBe('course')
      expect(notices[1]?.courseName).toBeNull()
      expect(notices[1]?.category).toBe('notice')
    } finally {
      store.close()
    }
  })

  it('解析考试列表的时间、状态和详情入口', () => {
    const html = `
      <table class="dataTable">
        <tbody>
          <tr class="dataTr">
            <td>1</td>
            <td><a href="/exam-ans/exam/test/examcode/examdetail?examId=88001">高等数学期中考试</a></td>
            <td>2026-11-20 14:00 至 2026-11-20 15:40</td>
            <td>100</td>
            <td>待进行</td>
            <td>未交</td>
            <td></td>
            <td>闭卷</td>
            <td><a href="/exam-ans/exam/test/examcode/examdetail?examId=88001">进入</a></td>
          </tr>
          <tr class="dataTr">
            <td>2</td>
            <td>大学英语随堂测验</td>
            <td>2026-10-12 09:00 至 2026-10-12 09:30</td>
            <td>30</td>
            <td>已结束</td>
            <td>已完成</td>
            <td>92</td>
            <td>在线</td>
            <td></td>
          </tr>
        </tbody>
      </table>
    `
    const exams = parseExamList(html)
    expect(exams).toHaveLength(2)
    expect(exams[0]).toMatchObject({
      externalId: '88001',
      title: '高等数学期中考试',
      startAt: '2026-11-20T06:00:00.000Z',
      endAt: '2026-11-20T07:40:00.000Z',
      durationMinutes: 100,
      examStatus: '待进行',
      answerStatus: '未交',
      score: null,
      mode: '闭卷',
      sourceUrl:
        'https://mooc1-api.chaoxing.com/exam-ans/exam/test/examcode/examdetail?examId=88001'
    })
    expect(exams[1]?.externalId).toMatch(/^exam:[0-9a-f]+$/)
    expect(exams[1]?.score).toBe('92')
  })

  it('解析考试列表并过滤分数占位符同时保留真实零分', () => {
    const html = `
      <table class="dataTable">
        <tbody>
          <tr class="dataTr">
            <td>1</td>
            <td><a href="/exam-ans/exam/test/examcode/examdetail?examId=88002">计算机网络期中</a></td>
            <td>2026-11-26 14:00 至 2026-11-26 15:40</td>
            <td>100</td>
            <td>待进行</td>
            <td>未交</td>
            <td>--</td>
            <td>闭卷</td>
            <td></td>
          </tr>
          <tr class="dataTr">
            <td>2</td>
            <td><a href="/exam-ans/exam/test/examcode/examdetail?examId=88003">离散数学测验</a></td>
            <td>2026-10-12 09:00 至 2026-10-12 09:30</td>
            <td>30</td>
            <td>已结束</td>
            <td>已完成</td>
            <td>0</td>
            <td>在线</td>
            <td></td>
          </tr>
        </tbody>
      </table>
    `
    const exams = parseExamList(html)
    expect(exams).toHaveLength(2)
    expect(exams[0]?.score).toBeNull()
    expect(exams[0]?.examStatus).toBe('待进行')
    expect(exams[1]?.score).toBe('0')
  })

  it('考试空列表返回空数组，缺少时间或列数的行跳过', () => {
    expect(parseExamList('<div>暂无符合条件的考试</div>')).toEqual([])
    expect(
      parseExamList(
        '<table><tr class="dataTr"><td>1</td><td>只有标题</td><td>没有时间</td></tr></table>'
      )
    ).toEqual([])
  })

  it('解析资料列表的文件夹、文件、外链和大小', () => {
    const html = `
      <div class="dataBody">
        <ul class="dataBody_td" type="afolder" id="800001001" dataname="课件">
          <li class="dataBody_file" onclick="toOpen('%E8%AF%BE%E4%BB%B6','afolder',800001001,'','','',2,1,'100001001','enc','','1794478873280','')"></li>
          <li class="dataBody_size_stu"> - </li>
        </ul>
        <ul class="dataBody_td" type="doc" id="800001002" dataname="复习测试题.doc">
          <li class="dataBody_file" onclick="toOpen('%E5%A4%8D%E4%B9%A0%E6%B5%8B%E8%AF%95%E9%A2%98.doc','doc',800001002,'','f06af491','',2,1,'100001001','enc','','1794478873280','')"></li>
          <li class="dataBody_size_stu"> 47KB </li>
        </ul>
        <ul class="dataBody_td" type="url" id="800001003" dataname="python模块函数">
          <li class="dataBody_file" onclick="toOpen('python%E6%A8%A1%E5%9D%97%E5%87%BD%E6%95%B0','url',800001003,'','','https://docs.python.org/zh-cn/3.13/py-modindex.html',2,0,'100001001','enc','','1794478873280','')"></li>
          <li class="dataBody_size_stu"> - </li>
        </ul>
      </div>
    `
    const items = parseMaterialList(html)
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      externalId: 'material:800001001',
      name: '课件',
      kind: 'folder',
      fileType: 'afolder',
      folderDataId: '800001001',
      folderEnc: 'enc'
    })
    expect(items[1]).toMatchObject({
      externalId: 'material:800001002',
      name: '复习测试题.doc',
      kind: 'file',
      fileType: 'doc',
      size: '47KB'
    })
    expect(items[2]).toMatchObject({
      externalId: 'material:800001003',
      name: 'python模块函数',
      kind: 'link',
      url: 'https://docs.python.org/zh-cn/3.13/py-modindex.html'
    })
  })

  it('资料文件夹支持 data-id / data-enc 属性与 toOpen 参数提取', () => {
    const html = `
      <ul class="dataBody_td" type="afolder" data-id="987654" data-enc="folder-enc-1" dataname="课件">
        <li class="dataBody_file" onclick="toOpen('x','afolder',111,'','','',2,1,'154','arg-enc','','1','')"></li>
      </ul>
      <ul class="dataBody_td" type="doc" id="12" dataname="讲义.pdf">
        <li class="dataBody_size_stu"> 10KB </li>
      </ul>
    `
    const items = parseMaterialList(html)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      externalId: 'material:111',
      folderDataId: '987654',
      folderEnc: 'folder-enc-1'
    })
    expect(items[1]?.folderDataId).toBeUndefined()
    expect(items[1]?.folderEnc).toBeUndefined()
    expect(items[1]?.folderPath).toBeUndefined()
    expect(items[1]?.parentExternalId).toBeUndefined()
  })

  it('同名资料没有平台 ID 时按稳定链接区分，避免静默覆盖', () => {
    const html = `
      <ul class="dataBody_td" type="doc" dataname="同名.pdf">
        <li class="dataBody_file" onclick="toOpen('a','doc','','','','https://p.ananas.chaoxing.com/star3/origin/a.pdf',2,0,'100001001','enc','','1','')"></li>
      </ul>
      <ul class="dataBody_td" type="doc" dataname="同名.pdf">
        <li class="dataBody_file" onclick="toOpen('b','doc','','','','https://p.ananas.chaoxing.com/star3/origin/b.pdf',2,0,'100001001','enc','','1','')"></li>
      </ul>
      <ul class="dataBody_td" type="doc" dataname="同名.pdf">
        <li class="dataBody_file" onclick="toOpen('a','doc','','','','https://p.ananas.chaoxing.com/star3/origin/a.pdf',2,0,'100001001','enc','','1','')"></li>
      </ul>
    `
    const items = parseMaterialList(html)
    expect(items).toHaveLength(2)
    expect(items[0]?.externalId).toMatch(/^material:url:/)
    expect(items[1]?.externalId).toMatch(/^material:url:/)
    expect(items[0]?.externalId).not.toBe(items[1]?.externalId)
  })

  it('资料分页合并时按 externalId 去重，并对部分页失败保持容错', () => {
    const pageOne = `
      <ul class="dataBody_td" type="doc" id="2001" dataname="第一页.doc">
        <li class="dataBody_size_stu"> 10KB </li>
      </ul>
      <ul class="dataBody_td" type="doc" id="2002" dataname="重复条目.pdf">
        <li class="dataBody_size_stu"> 20KB </li>
      </ul>
    `
    const pageTwo = `
      <ul class="dataBody_td" type="doc" id="2002" dataname="重复条目.pdf">
        <li class="dataBody_size_stu"> 20KB </li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="2003" dataname="第二页.pdf">
        <li class="dataBody_size_stu"> 30KB </li>
      </ul>
    `
    const merged = parseMaterialList(pageOne + pageTwo)
    expect(merged.map((item) => item.externalId)).toEqual([
      'material:2001',
      'material:2002',
      'material:2003'
    ])
    expect(merged).toHaveLength(3)

    const truncated = '<ul class="dataBody_td" type="doc" id="2004" dataname="截断'
    expect(parseMaterialList(pageOne + truncated)).toHaveLength(2)
    expect(parseMaterialList('')).toEqual([])
  })

  it('按周次判断课程是否出现在某一周', () => {
    expect(weekInSchedule('1-16', 10)).toBe(true)
    expect(weekInSchedule('1-8,10-12', 9)).toBe(false)
    expect(weekInSchedule('', 9)).toBe(true)
    expect(semesterWeekOf(new Date('2026-11-03T12:00:00+08:00'), '2026-08-31')).toBe(10)
  })
})

describe('学习通平台字段更新语义（DATA-012）', () => {
  interface TaskOverride {
    externalId?: string
    title?: string
    sourceUrl?: string
    courseExternalId?: string
    score?: string | null
    fullScore?: string | null
    teacherFeedback?: string | null
    submittedAt?: string | null
    attachments?: Array<{ name: string; size: string | null; objectId: string | null }>
    dueAt?: string
    detailRead?: boolean
    fieldStates?: {
      score: 'unread' | 'present' | 'confirmed_absent'
      fullScore: 'unread' | 'present' | 'confirmed_absent'
      teacherFeedback: 'unread' | 'present' | 'confirmed_absent'
      submittedAt: 'unread' | 'present' | 'confirmed_absent'
      deadline: 'unread' | 'present' | 'confirmed_absent'
      attachments: 'unread' | 'present' | 'confirmed_absent'
    }
  }

  function buildPull(task: TaskOverride): ChaoxingPullResult {
    const base = {
      score: '95',
      fullScore: '100',
      teacherFeedback: '完成得很好',
      submittedAt: '2026-11-01T08:00:00.000Z',
      attachments: [
        { name: '实验报告.pdf', size: '12KB', objectId: 'file-1' },
        { name: '代码.zip', size: '3KB', objectId: 'file-2' },
        { name: '截图.png', size: '1KB', objectId: 'file-3' }
      ],
      dueAt: '2026-11-20T15:59:00.000Z',
      detailRead: true
    }
    return {
      courses: [
        {
          externalId: '1001:2001',
          courseId: '1001',
          clazzId: '2001',
          cpi: '3001',
          name: '数据结构',
          teacher: '张老师',
          schedule: [],
          sourceUrl: 'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=1001&clazzid=2001'
        }
      ],
      tasks: [
        {
          externalId: '1001:2001:work-1',
          title: '第一次作业',
          description: '学习通作业',
          courseExternalId: '1001:2001',
          platformStatus: '已批阅',
          platformStatusKind: 'reviewed',
          sourceUrl: 'https://mooc1.chaoxing.com/mooc2/work/view?workId=1',
          ...base,
          ...task
        }
      ],
      errors: [],
      warnings: [],
      checkedAt: new Date().toISOString()
    }
  }

  async function seed(store: StudyNextStore): Promise<ChaoxingSessionService> {
    const service = new ChaoxingSessionService(
      store,
      fakeAdapter({ pull: async () => buildPull({}) })
    )
    await service.sync(true)
    return service
  }

  it('成绩从 90 改为 0 时更新为 0，不当作缺失', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const service = await seed(store)
      const first = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(first?.score).toBe('95')
      await new ChaoxingSessionService(
        store,
        fakeAdapter({ pull: async () => buildPull({ score: '0' }) })
      ).sync(true)
      const updated = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(updated?.score).toBe('0')
      expect(service.getStatus().syncedTasks).toBe(1)
    } finally {
      store.close()
    }
  })

  it('平台明确撤销成绩时清空旧成绩，但保留其他字段', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              score: null,
              fieldStates: {
                score: 'confirmed_absent',
                fullScore: 'present',
                teacherFeedback: 'present',
                submittedAt: 'present',
                deadline: 'present',
                attachments: 'present'
              }
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.score).toBeNull()
      expect(task?.fullScore).toBe('100')
      expect(task?.teacherFeedback).toBe('完成得很好')
    } finally {
      store.close()
    }
  })

  it('教师批语从有内容变为空时清空', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              teacherFeedback: null,
              fieldStates: {
                score: 'present',
                fullScore: 'present',
                teacherFeedback: 'confirmed_absent',
                submittedAt: 'present',
                deadline: 'present',
                attachments: 'present'
              }
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.teacherFeedback).toBeNull()
    } finally {
      store.close()
    }
  })

  it('附件从 3 个变为 2 个时按平台结果替换', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              attachments: [
                { name: '实验报告.pdf', size: '12KB', objectId: 'file-1' },
                { name: '代码.zip', size: '3KB', objectId: 'file-2' }
              ]
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.attachments.map((item) => item.name)).toEqual(['实验报告.pdf', '代码.zip'])
    } finally {
      store.close()
    }
  })

  it('附件被全部删除且页面完整渲染时清空附件', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              attachments: [],
              fieldStates: {
                score: 'present',
                fullScore: 'present',
                teacherFeedback: 'present',
                submittedAt: 'present',
                deadline: 'present',
                attachments: 'confirmed_absent'
              }
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.attachments).toEqual([])
    } finally {
      store.close()
    }
  })

  it('详情请求失败（未读取）时保留成绩、批语和附件', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              detailRead: false,
              score: null,
              teacherFeedback: null,
              attachments: [],
              fieldStates: {
                score: 'unread',
                fullScore: 'unread',
                teacherFeedback: 'unread',
                submittedAt: 'unread',
                deadline: 'unread',
                attachments: 'unread'
              }
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.score).toBe('95')
      expect(task?.teacherFeedback).toBe('完成得很好')
      expect(task?.attachments).toHaveLength(3)
    } finally {
      store.close()
    }
  })

  it('缺少 fieldStates 时不能仅凭 detailRead 清空旧字段（CP3-04）', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              detailRead: true,
              score: null,
              fullScore: null,
              teacherFeedback: null,
              submittedAt: null,
              attachments: []
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.score).toBe('95')
      expect(task?.fullScore).toBe('100')
      expect(task?.teacherFeedback).toBe('完成得很好')
      expect(task?.submittedAt).toBe('2026-11-01T08:00:00.000Z')
      expect(task?.attachments).toHaveLength(3)
    } finally {
      store.close()
    }
  })

  it('页面加载不完整（附件未扫描）时不清空已有附件', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              attachments: [],
              fieldStates: {
                score: 'present',
                fullScore: 'present',
                teacherFeedback: 'present',
                submittedAt: 'present',
                deadline: 'present',
                attachments: 'unread'
              }
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.attachments).toHaveLength(3)
    } finally {
      store.close()
    }
  })

  it('CP3-F2-03-R：历史 3 个附件 + 当前附件区加载中时保留 3 个', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      const parsed = parseHomeworkDetail(
        '<div>作业详情</div><div>题量：5</div>' +
          '<section aria-busy="true"><span>附件：</span><span>—</span></section>'
      )
      expect(parsed.fields.attachments).toBe('unread')
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              attachments: parsed.attachments,
              fieldStates: parsed.fields
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.attachments.map((item) => item.name)).toEqual([
        '实验报告.pdf',
        '代码.zip',
        '截图.png'
      ])
    } finally {
      store.close()
    }
  })

  it('CP3-F2-03-R：历史 3 个附件 + 完整扫描只剩 2 个时更新为 2 个', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      const parsed = parseHomeworkDetail(
        '<div>作业详情</div><div>题量：5</div><section data-loaded="true">' +
          '<div class="attach" data="file-1"><span class="dataName">实验报告.pdf</span>' +
          '<span class="dataSize">12KB</span></div>' +
          '<div class="attach" data="file-2"><span class="dataName">代码.zip</span>' +
          '<span class="dataSize">3KB</span></div></section>'
      )
      expect(parsed.fields.attachments).toBe('present')
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              attachments: parsed.attachments,
              fieldStates: parsed.fields
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.attachments.map((item) => item.name)).toEqual(['实验报告.pdf', '代码.zip'])
    } finally {
      store.close()
    }
  })

  it('CP3-F2-03-R：历史 3 个附件 + 完整扫描确认无附件时清空', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      const parsed = parseHomeworkDetail(
        '<div>作业详情</div><div>题量：5</div>' +
          '<section aria-busy="false"><span>附件：</span><span>暂无附件</span></section>'
      )
      expect(parsed.fields.attachments).toBe('confirmed_absent')
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              attachments: parsed.attachments,
              fieldStates: parsed.fields
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.attachments).toEqual([])
    } finally {
      store.close()
    }
  })

  it('CP3-F2-03-R2：历史 3 个附件 + 成绩区 data-loaded 但附件区忙碌时保留 3 个', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      const parsed = parseHomeworkDetail(
        '<div>作业详情</div><div>题量：5</div>' +
          '<div id="score" data-loaded="true"></div>' +
          '<section aria-busy="true">附件：—</section>'
      )
      expect(parsed.fields.attachments).toBe('unread')
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              attachments: parsed.attachments,
              fieldStates: parsed.fields
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.attachments.map((item) => item.name)).toEqual([
        '实验报告.pdf',
        '代码.zip',
        '截图.png'
      ])
    } finally {
      store.close()
    }
  })

  it('重复同步相同平台结果保持幂等', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({ pull: async () => buildPull({ score: '0', attachments: [] }) })
      )
      await service.sync(true)
      const once = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      await service.sync(true)
      const twice = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(twice?.score).toBe(once?.score)
      expect(twice?.attachments).toEqual(once?.attachments)
      expect(
        store.listTasks().filter((item) => item.externalId === '1001:2001:work-1')
      ).toHaveLength(1)
    } finally {
      store.close()
    }
  })

  it('平台清空成绩时不覆盖本地手动编辑的字段', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task).toBeTruthy()
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              score: null,
              fieldStates: {
                score: 'confirmed_absent',
                fullScore: 'present',
                teacherFeedback: 'present',
                submittedAt: 'present',
                deadline: 'present',
                attachments: 'present'
              }
            })
        })
      ).sync(true)
      const after = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      // 成绩不是可手动编辑字段，平台事实优先；批语与附件保持平台值。
      expect(after?.score).toBeNull()
      expect(after?.attachments).toHaveLength(3)
      expect(after?.id).toBe(task?.id)
    } finally {
      store.close()
    }
  })

  it('CP3-F2-01：历史单条 A 被当前单条 B 取代时不覆盖 A 的 Store 记录', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const first = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              externalId: '1001:2001:tconflict',
              title: '同名作业',
              sourceUrl: 'https://mooc1.chaoxing.com/work?chapterid=1'
            })
        })
      )
      await first.sync(true)
      const taskA = store.findTaskByExternalId('chaoxing', '1001:2001:tconflict')
      expect(taskA).toBeTruthy()
      const originalId = taskA?.id

      const second = new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              externalId: '1001:2001:tconflict',
              title: '同名作业',
              sourceUrl: 'https://mooc1.chaoxing.com/work?chapterid=2'
            })
        })
      )
      await second.sync(true)

      const taskAAfter = store.findTaskByExternalId('chaoxing', '1001:2001:tconflict')
      expect(taskAAfter?.id).toBe(originalId)
      const sameTitle = store.listTasks().filter((item) => item.title === '同名作业')
      expect(sameTitle).toHaveLength(2)
      expect(
        sameTitle.some(
          (item) =>
            typeof item.externalId === 'string' &&
            item.externalId.startsWith('1001:2001:tconflict:s')
        )
      ).toBe(true)
    } finally {
      store.close()
    }
  })

  it('CP3-F2-02：真实 Parser 的加载中字段经过 Service 不覆盖旧值', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      await seed(store)
      const parsed = parseHomeworkDetail(
        '<div>作业详情</div><div>题量：5</div><div>满分：加载中</div><div>成绩：加载中</div><div>教师批语：</div>'
      )
      await new ChaoxingSessionService(
        store,
        fakeAdapter({
          pull: async () =>
            buildPull({
              score: null,
              fullScore: null,
              teacherFeedback: null,
              submittedAt: null,
              attachments: [],
              fieldStates: parsed.fields
            })
        })
      ).sync(true)
      const task = store.findTaskByExternalId('chaoxing', '1001:2001:work-1')
      expect(task?.score).toBe('95')
      expect(task?.fullScore).toBe('100')
      expect(task?.teacherFeedback).toBe('完成得很好')
      expect(task?.attachments).toHaveLength(3)
    } finally {
      store.close()
    }
  })

  it('CP3-F2-04：身份异常警告排在普通警告之前且不会因前五条被截断', () => {
    const detail = buildDetail({
      errors: [],
      warnings: [
        '普通警告1',
        '普通警告2',
        '普通警告3',
        '普通警告4',
        '普通警告5',
        '普通警告6',
        'identity_unknown：作业「同名」无法确认对应关系，已跳过'
      ],
      courses: [],
      tasks: [],
      checkedAt: new Date().toISOString()
    })
    expect(detail).toContain('身份提示：')
    expect(detail).toContain('identity_unknown')
    expect(detail).toContain('普通警告6')
    expect(detail?.indexOf('identity_unknown')).toBeLessThan(detail?.indexOf('普通警告1') ?? 0)
  })
})

describe('学习通单任务详情', () => {
  const taskUrl = 'https://mooc1.chaoxing.com/mooc2/work/task?workId=42'
  const activeUrl = 'https://mooc1.chaoxing.com/mooc2/work/dowork?workId=42'
  const activeDetail = `<button id='btnBlueSubmit'>提交作业</button>
    <div>截止日期：2030-11-27 23:59</div>
    <iframe data='{"objectId":"published-file","filename":"题目.pdf","size":1258291}'></iframe>`

  it('单独读取作业详情并识别作答入口', async () => {
    const request = vi.fn(async () => ({
      status: 200,
      finalUrl: activeUrl,
      body: activeDetail,
      transport: 'session_fetch' as const
    }))
    const adapter = new ChaoxingSessionAdapter({ request, countCookieDomains: async () => 0 })
    const result = await adapter.fetchTaskDetail(taskUrl)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: taskUrl }))
    expect(result).toMatchObject({
      finalUrl: activeUrl,
      submissionClosed: false,
      detail: { complete: true }
    })
    expect(result.detail.attachments).toEqual([
      { name: '题目.pdf', size: '1.2M', objectId: 'published-file' }
    ])
  })

  it('在全量同步缓存期内立即刷新，未读字段和手动字段保留', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const { task } = store.upsertImportedTask(
        {
          title: '刚发布',
          description: '本机备注',
          courseId: null,
          kind: 'homework',
          priority: 'high',
          dueAt: '2030-11-20T00:00:00.000Z',
          reminderOffsets: [60],
          sourceUrl: taskUrl
        },
        {
          externalId: '1:2:42',
          source: 'chaoxing',
          platformStatusKind: 'not_submitted',
          teacherFeedback: '已有批语'
        }
      )
      const readDetail = vi.fn(async () => ({
        detail: parseHomeworkDetail(activeDetail),
        finalUrl: activeUrl,
        body: activeDetail,
        checkedAt: new Date().toISOString()
      }))
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({ fetchTaskDetail: readDetail })
      )
      expect((await service.sync(true)).lastSyncAt).not.toBeNull()
      expect((await service.sync(false)).lastRunCached).toBe(true)
      const beforePull = vi.fn(async () => undefined)
      const updated = await service.refreshTaskDetail(task.id, { beforePull })
      expect(beforePull).toHaveBeenCalledWith(expect.any(AbortSignal))
      expect(readDetail).toHaveBeenCalledWith(taskUrl, expect.any(AbortSignal))
      expect(updated).toMatchObject({
        id: task.id,
        dueAt: '2030-11-27T15:59:00.000Z',
        attachments: [{ name: '题目.pdf', objectId: 'published-file' }],
        teacherFeedback: '已有批语',
        description: '本机备注',
        priority: 'high',
        reminders: [{ offsetMinutes: 60 }]
      })
      expect(store.getTask(task.id)).toEqual(updated)

      const busyHtml =
        '<h1>作业详情</h1><div>题量：1</div><div class="attach" aria-busy="true">暂无</div>'
      readDetail.mockResolvedValueOnce({
        detail: parseHomeworkDetail(busyHtml),
        finalUrl: activeUrl,
        body: busyHtml,
        checkedAt: new Date().toISOString()
      })
      expect((await service.refreshTaskDetail(task.id)).attachments).toEqual(updated.attachments)
    } finally {
      store.close()
    }
  })

  it('账号切换使进行中的任务详情失效', async () => {
    const store = new StudyNextStore(':memory:')
    try {
      const { task } = store.upsertImportedTask(
        {
          title: '刚发布',
          description: '',
          courseId: null,
          kind: 'homework',
          priority: 'medium',
          dueAt: '2030-11-20T00:00:00.000Z',
          reminderOffsets: [],
          sourceUrl: taskUrl
        },
        { externalId: '1:2:42', source: 'chaoxing' }
      )
      const readDetail = vi.fn(async () => {
        service.beginAccountSwitch()
        return {
          detail: parseHomeworkDetail(activeDetail),
          finalUrl: activeUrl,
          body: activeDetail,
          checkedAt: new Date().toISOString()
        }
      })
      const service = new ChaoxingSessionService(
        store,
        fakeAdapter({ fetchTaskDetail: readDetail })
      )
      await expect(service.refreshTaskDetail(task.id)).rejects.toThrow('作业详情刷新已取消')
      expect(readDetail).toHaveBeenCalledTimes(1)
      expect(store.getTask(task.id)?.attachments).toEqual([])
    } finally {
      store.close()
    }
  })

  it('优先读取排在 20 项之后的未提交作业和待批阅作业', async () => {
    const courseHtml = `<ul class="course-list"><li>
      <a href="/visit/stucoursemiddle?courseid=1001&clazzid=2001&cpi=3001&ismooc2=1">
      <span class="course-name" title="数据结构">数据结构</span></a></li></ul>`
    const statuses = [
      ...Array<string>(20).fill('已批阅'),
      '待批阅',
      ...Array<string>(21).fill('未提交')
    ]
    const listHtml = statuses
      .map(
        (status, index) => `<li onclick="goTask(this);" data="/mooc2/work/task?workId=${index}">
      <p class="overHidden2 fl">作业 ${index}</p><p class="status fl">${status}</p></li>`
      )
      .join('')
    const details: string[] = []
    const adapter = new ChaoxingSessionAdapter(
      {
        countCookieDomains: async () => 1,
        request: async ({ url }) => {
          const { pathname, searchParams } = new URL(url)
          let body = ''
          if (pathname === '/base') body = '<div id="frame_content"></div><div>个人空间</div>'
          if (pathname.endsWith('/stucoursemiddle'))
            body = '<input name="enc" value="course-enc"><input name="workEnc" value="work-enc">'
          if (pathname === '/mooc2/work/list') body = listHtml
          if (pathname === '/mooc2/work/task') {
            details.push(searchParams.get('workId') ?? '')
            body = activeDetail
          }
          return { status: 200, finalUrl: url, body, transport: 'session_fetch' }
        }
      },
      async () => courseHtml
    )
    const result = await adapter.pullCourse('1001:2001')
    expect(result.tasks).toHaveLength(42)
    expect(details[0]).toBe('21')
    expect(details).toHaveLength(22)
    expect(details).toContain('20')
    expect(result.tasks[41]).toMatchObject({
      detailRead: true,
      attachments: [{ name: '题目.pdf' }]
    })
  })
})

describe('学习通资料文件夹递归读取', () => {
  const courseListHtml = `<ul class="course-list">
    <li>
      <a href="/visit/stucoursemiddle?courseid=1001&clazzid=2001&cpi=3001&ismooc2=1">
        <span class="course-name" title="数据结构">数据结构</span>
      </a>
      <p class="line2 color3" title="张老师">张老师</p>
    </li>
  </ul>`

  function folderRow(id: string, name: string, enc: string): string {
    return `<ul class="dataBody_td" type="afolder" id="${id}" dataname="${name}">
      <li class="dataBody_file" onclick="toOpen('x','afolder',${id},'','','',2,1,'154','${enc}','','1','')"></li>
    </ul>`
  }

  function fileRow(id: string, name: string): string {
    return `<ul class="dataBody_td" type="doc" id="${id}" dataname="${name}">
      <li class="dataBody_size_stu"> 10KB </li>
    </ul>`
  }

  interface FakeResponse {
    status: number
    finalUrl: string
    body: string
    transport: 'session_fetch'
  }

  function createAdapter(
    materialHtml: string,
    folderPages: Map<string, string | null>,
    requests: string[]
  ): ChaoxingSessionAdapter {
    const client = {
      countCookieDomains: async () => 2,
      request: async (input: { url: string }): Promise<FakeResponse> => {
        const { url } = input
        requests.push(url)
        const base: FakeResponse = {
          status: 200,
          finalUrl: url,
          body: '',
          transport: 'session_fetch'
        }
        if (url === 'https://i.chaoxing.com/base') {
          return { ...base, body: '<div id="frame_content"></div><div>个人空间</div>' }
        }
        if (url.includes('stucoursemiddle')) {
          return {
            ...base,
            body: '<input name="enc" value="course-enc"><input name="workEnc" value="">'
          }
        }
        if (url.includes('stu-datalist')) {
          const dataId = new URL(url).searchParams.get('dataId') ?? ''
          const page = folderPages.get(dataId)
          if (page === null) return { ...base, status: 403 }
          if (page !== undefined) return { ...base, body: page }
          return { ...base, status: 404 }
        }
        return base
      }
    }
    return new ChaoxingSessionAdapter(
      client as never,
      async () => courseListHtml,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => materialHtml
    )
  }

  it('scans chapter attachments despite task points, follows extra cards, and reports failed sections', async () => {
    const section = (id: string, number: string) =>
      `<div class="chapter_item" title="${number}" onclick="toOld('1001', '${id}', '3001',0)"><span class="catalog_sbar">${number}</span></div></li>`
    const chapterHtml =
      '<div>已完成任务点: <span>1</span>/2</div>' +
      '<div class="catalog_num fl"><span><i><em>1</em></i></span></div>' +
      '<div class="catalog_name newCatalog_name"><a class="clicktitle"><span title="第一章"></span></a></div>' +
      section('2002', '1.1') +
      section('2003', '1.2') +
      section('2004', '1.3')
    const cards = (names: string[]) =>
      JSON.stringify({
        attachments: names.map((name) => ({ property: { name, objectid: name } }))
      })
    const calls: string[] = []
    const adapter = new ChaoxingSessionAdapter(
      {
        countCookieDomains: async () => 1,
        request: async ({ url }) => {
          const { pathname, searchParams } = new URL(url)
          let body = ''
          let status = 200
          if (pathname === '/base') body = '<div id="frame_content">个人空间</div>'
          if (pathname.endsWith('/studentcourse')) body = chapterHtml
          if (pathname.endsWith('/knowledge/cards')) {
            const id = searchParams.get('knowledgeid')
            const num = searchParams.get('num')
            calls.push(`${id}:${num}`)
            if (id === '2003') status = 404
            else if (id === '2002')
              body =
                num === '0'
                  ? '<a onclick="changeDisplayContent(1)">2</a>' + cards(['a.pdf'])
                  : cards(['a.pdf', 'b.docx'])
          }
          return { status, finalUrl: url, body, transport: 'session_fetch' }
        }
      },
      async () => courseListHtml
    )
    const result = await adapter.pullCourse('1001:2001')
    expect(calls.sort()).toEqual(['2002:0', '2002:1', '2003:0', '2004:0'])
    expect(result.chapters?.[0]).toMatchObject({
      total: 2,
      chapters: [
        {
          contentSections: [
            { number: '1.1', resources: [{ name: 'a.pdf' }, { name: 'b.docx' }] },
            { number: '1.2', resources: [] },
            { number: '1.3', resources: [] }
          ]
        }
      ]
    })
    expect(result.warnings).toContain('章节附件 数据结构：1 个小节读取失败（1.2）')
  })

  it('递归读取子文件夹并附带 folderPath / parentExternalId', async () => {
    const rootHtml = `${folderRow('137', '课件', 'folder-enc')}${fileRow('11', '课程说明.pdf')}`
    const chapterHtml = `${folderRow('138', '第一章', 'chapter-enc')}${fileRow('12', '讲义.pdf')}`
    const labHtml = fileRow('13', '实验.doc')
    const requests: string[] = []
    const adapter = createAdapter(
      rootHtml,
      new Map([
        ['137', chapterHtml],
        ['138', labHtml]
      ]),
      requests
    )

    const result = await adapter.pullCourse('1001:2001')
    const items = result.materials?.[0]?.items ?? []
    expect(result.warnings).toEqual([])
    expect(items.map((item) => item.externalId)).toEqual([
      'material:137',
      'material:11',
      'material:138',
      'material:12',
      'material:13'
    ])

    const folder = items.find((item) => item.externalId === 'material:137')
    expect(folder).toMatchObject({ kind: 'folder', folderDataId: '137', folderEnc: 'folder-enc' })
    expect(folder?.folderPath).toBeUndefined()

    const chapter = items.find((item) => item.externalId === 'material:138')
    expect(chapter).toMatchObject({
      folderPath: '课件',
      parentExternalId: 'material:137'
    })

    const lab = items.find((item) => item.externalId === 'material:13')
    expect(lab).toMatchObject({
      folderPath: '课件 / 第一章',
      parentExternalId: 'material:138'
    })
    expect(lab?.sourceUrl).toContain('stucoursemiddle?courseid=1001')

    const folderRequests = requests.filter(
      (url) => url.includes('stu-datalist') && new URL(url).searchParams.get('dataId') !== '0'
    )
    expect(folderRequests).toHaveLength(2)
    const first = new URL(folderRequests[0] ?? '')
    expect(first.searchParams.get('courseid')).toBe('1001')
    expect(first.searchParams.get('clazzid')).toBe('2001')
    expect(first.searchParams.get('cpi')).toBe('3001')
    expect(first.searchParams.get('ut')).toBe('s')
    expect(first.searchParams.get('type')).toBe('1')
    expect(first.searchParams.get('dataId')).toBe('137')
    expect(first.searchParams.get('enc')).toBe('folder-enc')
    const second = new URL(folderRequests[1] ?? '')
    expect(second.searchParams.get('dataId')).toBe('138')
    expect(second.searchParams.get('enc')).toBe('chapter-enc')
  })

  it('单个子文件夹读取失败时保留父级资料并给出不完整警告', async () => {
    const rootHtml = `${folderRow('137', '课件', 'folder-enc')}${fileRow('11', '课程说明.pdf')}`
    const requests: string[] = []
    const adapter = createAdapter(rootHtml, new Map([['137', null]]), requests)

    const result = await adapter.pullCourse('1001:2001')
    const items = result.materials?.[0]?.items ?? []
    expect(items.map((item) => item.externalId)).toEqual(['material:137', 'material:11'])
    expect(result.warnings.join(' ')).toContain('子文件夹「课件」读取失败')
    expect(result.warnings.join(' ')).toContain('该目录内容可能不完整')
  })

  it('超过最大层级的文件夹只记录条目不继续请求，并提示层级截断', async () => {
    const rootHtml = folderRow('1', 'A', 'e1')
    const requests: string[] = []
    const adapter = createAdapter(
      rootHtml,
      new Map([
        ['1', `${folderRow('2', 'B', 'e2')}${fileRow('21', 'a.pdf')}`],
        ['2', `${folderRow('3', 'C', 'e3')}${fileRow('22', 'b.pdf')}`],
        ['3', `${folderRow('4', 'D', 'e4')}${fileRow('23', 'c.pdf')}`],
        ['4', `${fileRow('24', 'd.pdf')}`]
      ]),
      requests
    )

    const result = await adapter.pullCourse('1001:2001')
    const items = result.materials?.[0]?.items ?? []
    expect(items.map((item) => item.externalId)).toEqual([
      'material:1',
      'material:2',
      'material:21',
      'material:3',
      'material:22',
      'material:4',
      'material:23'
    ])
    const deepest = items.find((item) => item.externalId === 'material:4')
    expect(deepest).toMatchObject({ folderPath: 'A / B / C' })
    expect(items.some((item) => item.externalId === 'material:24')).toBe(false)

    // `dataId=0` 是根目录的纯 HTTP 快路径，不计入子文件夹请求。
    const folderRequests = requests.filter(
      (url) => url.includes('stu-datalist') && new URL(url).searchParams.get('dataId') !== '0'
    )
    expect(folderRequests.map((url) => new URL(url).searchParams.get('dataId'))).toEqual([
      '1',
      '2',
      '3'
    ])
    expect(result.warnings.join(' ')).toContain('文件夹层级超过 3 层')
  })
})

describe('真实学习通页面回归：嵌套操作菜单课程卡与未批阅作业得分', () => {
  it('解析含嵌套 hanlde-list <li> 的真实课程列表卡片，完整提取课程名、教师与教学班名', () => {
    const realStyleHtml = `
      <ul class="course-list" id="courseList">
        <li class="course clearfix catalog_0 learnCourse stu_100001001" id="c_200001001">
          <div class="course-cover">
            <a href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200001001&clazzid=100001001&cpi=900001001&ismooc2=1">
              <img src="https://p.ananas.chaoxing.com/cover.jpg" />
            </a>
            <ul class="hanlde-list">
              <li class="move-to">移动到</li>
              <li class="quit-course">退课</li>
            </ul>
          </div>
          <div class="course-info">
            <h3 class="inlineBlock">
              <a class="color1" href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200001001&clazzid=100001001&cpi=900001001&ismooc2=1">
                <span class="course-name overHidden2" title="程序设计基础">程序设计基础</span>
              </a>
            </h3>
            <p class="line2 color3" title="王老师">王老师</p>
            <p class="overHidden1">班级：程序设计基础-26计算机1班(实验班)</p>
          </div>
        </li>
        <li class="course clearfix catalog_0 learnCourse stu_100001002" id="c_200001001">
          <div class="course-cover">
            <a href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200001001&clazzid=100001002&cpi=900001001&ismooc2=1">
              <img src="https://p.ananas.chaoxing.com/cover.jpg" />
            </a>
            <ul class="hanlde-list">
              <li class="move-to">移动到</li>
              <li class="quit-course">退课</li>
            </ul>
          </div>
          <div class="course-info">
            <h3 class="inlineBlock">
              <a class="color1" href="https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200001001&clazzid=100001002&cpi=900001001&ismooc2=1">
                <span class="course-name overHidden2" title="程序设计基础">程序设计基础</span>
              </a>
            </h3>
            <p class="line2 color3" title="王老师">王老师</p>
            <p class="overHidden1">班级：程序设计基础-26计算机1班(实验班)-实践</p>
          </div>
        </li>
      </ul>`

    const parsed = parseCourseList(realStyleHtml)
    expect(parsed).toEqual([
      {
        courseId: '200001001',
        clazzId: '100001001',
        cpi: '900001001',
        name: '程序设计基础',
        teacher: '王老师',
        className: '26计算机1班(实验班)'
      },
      {
        courseId: '200001001',
        clazzId: '100001002',
        cpi: '900001001',
        name: '程序设计基础',
        teacher: '王老师',
        className: '26计算机1班(实验班)-实践'
      }
    ])
  })

  it('upsertProviderCourse 绝不用占位名“未命名课程”覆盖已有真实课程名', () => {
    const dbPath = join(tmpdir(), `studynext-course-name-guard-${Date.now()}.sqlite`)
    const store = new StudyNextStore(dbPath)
    try {
      store.upsertProviderCourse(
        {
          externalId: '200002001:100002001',
          name: '高等数学Ⅰ（上）',
          teacher: '李老师',
          sourceUrl:
            'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200002001&clazzid=100002001',
          clazzId: '100002001',
          className: '高等数学Ⅰ（上）-26计算机1班'
        },
        'chaoxing'
      )
      const afterDegraded = store.upsertProviderCourse(
        {
          externalId: '200002001:100002001',
          name: '未命名课程',
          teacher: '',
          sourceUrl:
            'https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=200002001&clazzid=100002001',
          clazzId: '100002001'
        },
        'chaoxing'
      )
      expect(afterDegraded.course.name).toBe('高等数学Ⅰ（上）')
      expect(afterDegraded.course.teacher).toBe('李老师')
      expect(afterDegraded.course.className).toBe('高等数学Ⅰ（上）-26计算机1班')
    } finally {
      store.close()
    }
  })

  it('parseHomeworkDetail 不把“智能分析”后紧跟的题型题量数字误判为得分，并正确保留已出分成绩与作业批语', () => {
    const ungradedHtml = `
      <div>作业详情</div>
      <h1>作业3</h1>
      <div>题量: 14 满分: 92 作答时间: 11-16 08:01 至 11-23 08:01</div>
      <div>智能分析</div>
      <div>一. 单选题（共3题，15分） 1. (单选题, 5分) 关于卷积神经网络...</div>`
    const ungraded = parseHomeworkDetail(ungradedHtml)
    expect(ungraded.complete).toBe(true)
    expect(ungraded.fullScore).toBe(92)
    expect(ungraded.score).toBeNull()
    expect(ungraded.fields.score).toBe('unread')

    const unsubmittedHtml = `
      <div>作业详情</div>
      <h1>第一章作业</h1>
      <div>题量: 1 满分: 100 作答时间: 10-28 15:02 至 11-01 15:02</div>
      <div>智能分析</div>
      <div>一. 简答题（共1题，100分） 1. (简答题) 做完拍照上传学习通</div>`
    const unsubmitted = parseHomeworkDetail(unsubmittedHtml)
    expect(unsubmitted.complete).toBe(true)
    expect(unsubmitted.fullScore).toBe(100)
    expect(unsubmitted.score).toBeNull()

    const gradedWithFeedback = parseHomeworkDetail(`
      <div>作业详情</div>
      <h1>学生实习资料汇总</h1>
      <div>题量: 1 满分: 100 作答时间: 10-14 18:52 至 11-11 12:00</div>
      <div>智能分析 96 分</div>
      <div>作业批语： 打印时注意单双页。</div>
      <div>一. 其它（共1题，100分）</div>`)
    expect(gradedWithFeedback.score).toBe('96')
    expect(gradedWithFeedback.fields.score).toBe('present')
    expect(gradedWithFeedback.teacherFeedback).toBe('打印时注意单双页。')

    const gradedNoFeedback = parseHomeworkDetail(`
      <div>作业详情</div>
      <h1>德法 作业1</h1>
      <div>题量: 25 满分: 100 作答时间: 11-18 20:00 至 11-30 20:00</div>
      <div>智能分析 98 分</div>
      <div>一. 单选题（共15题，60分）</div>`)
    expect(gradedNoFeedback.score).toBe('98')
    expect(gradedNoFeedback.fields.score).toBe('present')
  })
})
