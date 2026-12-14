import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import type { WebContentsView } from 'electron'
import type {
  HomeworkDraftQuestionAnswer,
  HomeworkSubmissionDraftUpsertInput,
  StudyNextApi
} from '../../src/shared/types'

const ROOT = process.cwd()
const PORTAL_HOST = 'test.chaoxing.com'
const DATA_DIR = mkdtempSync(join(ROOT, '.tmp-e2e-hw-submission-'))
const DB_PATH = join(DATA_DIR, 'workspaces', 'local.sqlite')
const ATTACHMENT_PATH = join(DATA_DIR, 'studynext-e2e-attachment.txt')
const ATTACHMENT_NAME = 'studynext-e2e-attachment.txt'
const ATTACHMENT_MARKER = 'STUDYNEXT_E2E_ATTACHMENT_BODY_OK'
/** 磁盘上真实存在、但从未经过文件选择器/拖拽登记的白名单外路径。 */
const UNAUTHORIZED_ATTACHMENT_PATH = join(DATA_DIR, 'unauthorized-injected-attachment.txt')
const SINGLE_TASK_ID = 'e2e-hw-single'
const MULTI_TASK_ID = 'e2e-hw-multi'
const NOTE_TITLE = '多选题实验报告草稿'
const NOTE_MARKER = 'STUDYNEXT_NOTE_IMPORT_OK'
const COURSE_NAME = '作业提交 E2E 课程'
const SINGLE_DRAFT_MARKER = 'STUDYNEXT_E2E_DRAFT_OK'
const SECOND_DRAFT_MARKER = 'STUDYNEXT_SECOND_ANSWER_OK'

interface RecordedRequest {
  method: string
  path: string
  contentType: string | null
  body: string
}

interface StudyNextWindow {
  studynext: StudyNextApi
}

interface SubmitDetectState {
  __submitDetectCount?: number
  __submitDetectHooked?: boolean
}

let server: Server
let baseUrl = ''
let app: ElectronApplication
let page: Page
const requests: RecordedRequest[] = []

function respondJson(response: ServerResponse, payload: unknown): void {
  response.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store'
  })
  response.end(JSON.stringify(payload))
}

function respondHtml(response: ServerResponse, html: string): void {
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store'
  })
  response.end(html)
}

const MOCK_RUNTIME = `
(function () {
  var editors = {};

  function hostOf(id) {
    return document.getElementById('editor-host-' + id);
  }

  function createEditor(id) {
    var host = hostOf(id);
    var textarea = document.getElementById(id);
    var html = textarea && typeof textarea.value === 'string' ? textarea.value : '';
    if (host && html) host.innerHTML = html;
    var api = {
      id: id,
      isReady: true,
      body: host,
      getContent: function () {
        return html;
      },
      setContent: function (next, isAppend) {
        var value = String(next == null ? '' : next);
        html = isAppend && html ? html + value : value;
        if (host) host.innerHTML = html;
        if (textarea) textarea.value = html;
        return html;
      },
      sync: function () {
        if (textarea) textarea.value = html;
      },
      focus: function () {},
      ready: function (callback) {
        if (typeof callback === 'function') callback();
      }
    };
    editors[id] = api;
    return api;
  }

  window.UE = {
    getEditor: function (id) {
      return editors[id] || createEditor(id);
    }
  };

  window.__studynextUploads = [];
  window.__studynextSaveWorkCalls = [];

  function insertAttachment(editorId, objectId, fileName, sizeBytes) {
    var template =
      '<iframe class="attach-iframe" objectid="' +
      objectId +
      '" filename="' +
      fileName +
      '" filesize="' +
      sizeBytes +
      '"></iframe>';
    var editor = window.UE.getEditor(editorId);
    editor.setContent(template, true);
    editor.sync();
    return template;
  }

  function uploadFile(editorId, file) {
    var form = new FormData();
    form.append('file', file, file.name);
    form.append('uploadtype', 'work');
    form.append('editorId', editorId);
    return fetch('/upload-ans/ueditorupload/attachment?uploadtype=work', {
      method: 'POST',
      body: form
    })
      .then(function (response) {
        if (!response.ok) throw new Error('upload status ' + response.status);
        return response.json();
      })
      .then(function (data) {
        var objectId = (data && data.objectId) || 'obj-fallback';
        window.__studynextUploads.push({
          editorId: editorId,
          name: file.name,
          size: file.size,
          objectId: objectId
        });
        insertAttachment(editorId, objectId, file.name, file.size);
      })
      .catch(function (error) {
        window.__studynextUploadError = String(error && error.message ? error.message : error);
      });
  }

  Array.prototype.forEach.call(document.querySelectorAll('input[type="file"]'), function (input) {
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (!file) return;
      uploadFile(input.getAttribute('data-editor-id'), file);
    });
  });

  window.saveWork = function () {
    var answers = {};
    Array.prototype.forEach.call(
      document.querySelectorAll('textarea[id^="answer"]'),
      function (textarea) {
        answers[textarea.id] = textarea.value;
      }
    );
    var workId = window.__studynextWorkId || '';
    var body = new URLSearchParams();
    body.set('workId', workId);
    body.set('answers', JSON.stringify(answers));
    window.__studynextSaveWorkCalls.push({ workId: workId, answers: answers });
    return fetch(
      '/mooc-ans/work/addStudentWorkNewWeb?saveStatus=1&workId=' + encodeURIComponent(workId),
      {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: body.toString()
      }
    )
      .then(function (response) {
        if (!response.ok) throw new Error('saveWork status ' + response.status);
        var hint = document.getElementById('save-hint');
        if (hint) hint.textContent = '保存成功！';
        return response.json();
      })
      .then(function () {
        // 学习通真实页面在暂时保存成功后弹“保存成功”，此处同样弹一次供应用捕获确认。
        window.alert('保存成功！');
      })
      .catch(function (error) {
        window.__studynextSaveWorkError = String(error && error.message ? error.message : error);
      });
  };

  var submitButton = document.getElementById('studynext-submit');
  if (submitButton) {
    submitButton.addEventListener('click', function () {
      var hint = document.getElementById('submit-hint');
      if (hint) hint.textContent = '正在提交…';
      window.__studynextSubmitCalls = (window.__studynextSubmitCalls || 0) + 1;
      var workId = window.__studynextWorkId || '';
      var body = new URLSearchParams();
      body.set('workId', workId);
      // 真实提交：与“暂时保存”共用同一接口，但不带 saveStatus=1。
      fetch('/mooc-ans/work/addStudentWorkNewWeb?workId=' + encodeURIComponent(workId), {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: body.toString()
      })
        .then(function (response) {
          if (!response.ok) throw new Error('submit status ' + response.status);
          return response.json();
        })
        .then(function () {
          if (hint) hint.textContent = '提交成功！';
        })
        .catch(function (error) {
          window.__studynextSubmitError = String(error && error.message ? error.message : error);
        });
    });
  }
})();
`

const PAGE_STYLE = `
  body { font-family: system-ui, sans-serif; margin: 0; padding: 20px; background: #f7f8fa; }
  h1 { font-size: 18px; }
  .questionLi { background: #fff; border: 1px solid #e2e5ea; padding: 14px; margin-bottom: 14px; }
  .colorShallow { display: inline-block; color: #7a8290; font-size: 12px; margin-bottom: 6px; }
  .qtContent { margin-bottom: 10px; }
  .edui-editor { min-height: 96px; border: 1px dashed #c8ccd4; padding: 8px; margin: 8px 0; }
  textarea { width: 100%; min-height: 48px; }
  .webuploader-container { position: relative; margin-top: 8px; }
  .webuploader-element-invisible { position: absolute; width: 1px; height: 1px; opacity: 0; }
  #studynext-submit { padding: 8px 18px; }
`

function singleQuestionPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>E2E 单题主观作业</title>
    <style>${PAGE_STYLE}</style>
  </head>
  <body>
    <h1>第五章 实验作业（单题）</h1>
    <form id="workForm">
      <div class="questionLi" data-question-id="q1">
        <div class="mark_name">
          <span class="colorShallow">简答题</span>
          <div class="qtContent">请结合本章内容简述二叉树的先序遍历过程，并写出你的实验步骤。</div>
        </div>
        <div class="edui-editor" id="editor-host-answer1001"></div>
        <textarea id="answer1001" name="answer1001"></textarea>
        <div class="webuploader-container">
          <input
            type="file"
            id="pickfiles-answer1001"
            name="file"
            class="webuploader-element-invisible"
            data-editor-id="answer1001"
          />
        </div>
      </div>
      <button type="button" id="studynext-submit">提交</button>
      <span id="submit-hint"></span>
      <span id="save-hint"></span>
    </form>
    <script>
      window.__studynextWorkId = 'ss-e2e-single';
      ${MOCK_RUNTIME}
    </script>
  </body>
</html>`
}

function multiQuestionPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <title>E2E 多题主观作业</title>
    <style>${PAGE_STYLE}</style>
  </head>
  <body>
    <h1>第六章 实验报告（多题）</h1>
    <form id="workForm">
      <div class="questionLi" data-question-id="q1">
        <div class="mark_name">
          <span class="colorShallow">简答题</span>
          <div class="qtContent">请补全实验报告：实验目的与实验结论。</div>
        </div>
        <div class="edui-editor" id="editor-host-answer2001"></div>
        <textarea id="answer2001" name="answer2001">&lt;p&gt;实验目的：请填写&lt;/p&gt;&lt;p&gt;实验结论：请填写&lt;/p&gt;</textarea>
        <div class="webuploader-container">
          <input
            type="file"
            id="pickfiles-answer2001"
            name="file"
            class="webuploader-element-invisible"
            data-editor-id="answer2001"
          />
        </div>
      </div>
      <div class="questionLi" data-question-id="q2">
        <div class="mark_name">
          <span class="colorShallow">论述题</span>
          <div class="qtContent">请撰写实验结论，并说明与前序遍历的关系。</div>
        </div>
        <div class="edui-editor" id="editor-host-answer2002"></div>
        <textarea id="answer2002" name="answer2002"></textarea>
        <div class="webuploader-container">
          <input
            type="file"
            id="pickfiles-answer2002"
            name="file"
            class="webuploader-element-invisible"
            data-editor-id="answer2002"
          />
        </div>
      </div>
      <div class="questionLi" data-question-id="q3">
        <div class="mark_name">
          <span class="colorShallow">单选题</span>
          <div class="qtContent">下列哪一项属于线性结构？</div>
        </div>
        <label><input type="radio" name="answer3001" value="A" /> A. 数组</label>
        <label><input type="radio" name="answer3001" value="B" /> B. 二叉树</label>
      </div>
      <button type="button" id="studynext-submit">提交</button>
      <span id="submit-hint"></span>
      <span id="save-hint"></span>
    </form>
    <script>
      window.__studynextWorkId = 'ss-e2e-multi';
      ${MOCK_RUNTIME}
    </script>
  </body>
</html>`
}

function createHomeworkServer(): Promise<void> {
  const key = readFileSync(join(ROOT, 'tests', 'fixtures', 'portal-test.key'))
  const cert = readFileSync(join(ROOT, 'tests', 'fixtures', 'portal-test.crt'))
  server = createServer({ key, cert }, (request, response) => {
    const url = new URL(request.url ?? '/', `https://${PORTAL_HOST}`)
    if (request.method === 'POST') {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        const contentType = request.headers['content-type']
        requests.push({
          method: 'POST',
          path: `${url.pathname}${url.search}`,
          contentType: typeof contentType === 'string' ? contentType : null,
          body: Buffer.concat(chunks).toString('utf8')
        })
        if (url.pathname.startsWith('/upload-ans/ueditorupload/attachment')) {
          respondJson(response, {
            state: 'SUCCESS',
            objectId: 'obj-e2e-1',
            filename: ATTACHMENT_NAME
          })
          return
        }
        if (url.pathname.startsWith('/mooc-ans/work/addStudentWorkNewWeb')) {
          respondJson(response, { msg: '保存成功！', status: true })
          return
        }
        respondJson(response, { ok: true })
      })
      return
    }
    if (url.pathname === '/mooc-ans/mooc2/work/dowork-single') {
      respondHtml(response, singleQuestionPage())
      return
    }
    if (url.pathname === '/mooc-ans/mooc2/work/dowork-multi') {
      respondHtml(response, multiQuestionPage())
      return
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    response.end('not found')
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port
      baseUrl = `https://${PORTAL_HOST}:${port}`
      resolve()
    })
  })
}

function buildLaunchEnv(): Record<string, string> {
  const env: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
  env.STUDYNEXT_DATA_DIR = DATA_DIR
  delete env.ELECTRON_RUN_AS_NODE
  return env
}

async function launchApp(): Promise<{ app: ElectronApplication; page: Page }> {
  const instance = await electron.launch({
    args: [
      '.',
      '--no-sandbox',
      '--disable-gpu',
      `--user-data-dir=${DATA_DIR}`,
      `--host-resolver-rules=MAP ${PORTAL_HOST} 127.0.0.1`,
      '--ignore-certificate-errors',
      '--no-proxy-server'
    ],
    cwd: ROOT,
    env: buildLaunchEnv()
  })
  const win = await instance.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await expect(win.locator('.loading-screen')).toHaveCount(0, { timeout: 20_000 })
  await instance.evaluate(({ session }) => {
    session
      .fromPartition('persist:studynext-portal')
      .setCertificateVerifyProc((_request, callback) => callback(0))
  })
  return { app: instance, page: win }
}

async function waitForFile(filePath: string): Promise<void> {
  const deadline = Date.now() + 20_000
  while (!existsSync(filePath)) {
    if (Date.now() > deadline) throw new Error(`等待数据库文件超时：${filePath}`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

function seedHomeworkData(): void {
  const db = new DatabaseSync(DB_PATH)
  try {
    const now = new Date().toISOString()
    const due = new Date(Date.now() + 72 * 3_600_000).toISOString()

    db.prepare(
      `INSERT INTO courses
        (id, external_id, name, code, teacher, semester, category, color, favorite,
         clazz_id, class_name, schedule_json, source, source_url, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, '[]', 'chaoxing', ?, ?, ?)`
    ).run(
      'course-hw-e2e',
      'e2e-course-1001:e2e-clazz-2001',
      COURSE_NAME,
      'CS-E2E',
      '测试教师',
      '2026-2027-1',
      '必修',
      '#2558d9',
      'e2e-clazz-2001',
      '作业提交 E2E 教学班',
      baseUrl,
      now,
      now
    )

    db.prepare(
      `INSERT INTO course_chapters
        (id, course_id, external_id, title, sort_order, progress, source_url,
         sections_json, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'chaoxing', ?, ?)`
    ).run(
      'chapter-hw-e2e',
      'course-hw-e2e',
      'e2e-course-1001:ch:1',
      '第 1 章 树与遍历',
      0,
      100,
      baseUrl,
      now,
      now
    )

    const insertTask = db.prepare(
      `INSERT INTO tasks (
        id, course_id, title, description, kind, due_at, priority, status,
        completed_at, completion_source, source, external_id, source_url,
        platform_status, platform_status_kind, submitted_at, score, full_score,
        teacher_feedback, attachments_json, manual_fields_json,
        field_sources_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'homework', ?, 'high', 'todo', NULL, NULL, 'chaoxing', ?, ?, ?, 'not_submitted', NULL, NULL, '100', NULL, '[]', '[]', '{}', ?, ?)`
    )

    insertTask.run(
      SINGLE_TASK_ID,
      'course-hw-e2e',
      'E2E 单题主观作业',
      '单题作业：空答题框自动填充、真实附件上传与云端暂存',
      due,
      'e2e:hw:single',
      `${baseUrl}/mooc-ans/mooc2/work/dowork-single?workId=ss-e2e-single`,
      '未交',
      now,
      now
    )
    insertTask.run(
      MULTI_TASK_ID,
      'course-hw-e2e',
      'E2E 多题主观作业',
      '多题作业：老师模板、逐题确认与关联笔记直送',
      due,
      'e2e:hw:multi',
      `${baseUrl}/mooc-ans/mooc2/work/dowork-multi?workId=ss-e2e-multi`,
      '未交',
      now,
      now
    )

    db.prepare(
      `INSERT INTO study_notes
        (id, course_id, chapter_id, task_id, title, content, kind, tags_json,
         pinned, review_state, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', '["实验"]', 0, 'none', 'manual', ?, ?)`
    ).run(
      'note-hw-e2e',
      'course-hw-e2e',
      'chapter-hw-e2e',
      MULTI_TASK_ID,
      NOTE_TITLE,
      `# 实验预习\n\n- 梳理先序遍历顺序\n- ${NOTE_MARKER}`,
      now,
      now
    )

    // 直接预置“已授权附件”草稿：重启后 getDraft() 读回 SQLite 草稿时会重新
    // 登记授权（authorizeHomeworkFile → rememberDraft），因此渲染进程无需也不
    // 允许再把未授权的原始本地路径塞进 saveDraft。
    const seededAttachmentAnswers: HomeworkDraftQuestionAnswer[] = [
      {
        questionKey: '__default__',
        questionIndex: 1,
        contentMarkdown: '',
        writeMode: 'replace',
        files: [
          {
            id: 'e2e-attachment-1',
            filePath: ATTACHMENT_PATH,
            name: ATTACHMENT_NAME,
            sizeBytes: 0
          }
        ]
      }
    ]
    db.prepare(
      `INSERT INTO homework_submission_drafts
        (task_id, answers_json, auto_save_cloud_draft, source_note_id,
         last_probed_at, last_staged_at, updated_at)
       VALUES (?, ?, 1, NULL, NULL, NULL, ?)`
    ).run(SINGLE_TASK_ID, JSON.stringify(seededAttachmentAnswers), now)
  } finally {
    db.close()
  }
}

async function openTasksPage(): Promise<void> {
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: /作业/ })
    .click()
  await expect(page.getByRole('heading', { name: '作业', exact: true })).toBeVisible()
}

async function openTaskDetail(taskTitle: string): Promise<void> {
  await openTasksPage()
  await page.locator('.task-row-main', { hasText: taskTitle }).click()
  await expect(page.locator('.modal')).toBeVisible()
}

function readPortalEditorContent(editorId: string): Promise<string | null> {
  return app.evaluate(async ({ BrowserWindow }, targetId) => {
    const win = BrowserWindow.getAllWindows()[0]
    const view = win?.contentView.children.find((child) => 'webContents' in child) as
      | WebContentsView
      | undefined
    if (!view || view.webContents.isDestroyed()) return null
    const result = (await view.webContents.executeJavaScript(
      `(() => {
        const ue = window.UE;
        if (!ue || typeof ue.getEditor !== 'function') return null;
        const editor = ue.getEditor(${JSON.stringify(targetId)});
        return editor && typeof editor.getContent === 'function'
          ? String(editor.getContent() || '')
          : null;
      })()`
    )) as unknown
    return typeof result === 'string' ? result : null
  }, editorId)
}

function readSubmitDetectCount(): Promise<number> {
  return page.evaluate(() => (window as unknown as SubmitDetectState).__submitDetectCount ?? -1)
}

/** 在渲染进程挂一个稳定的提交检测探针，确保“暂存不误判为最终提交”可被断言。 */
async function ensureSubmitDetectProbe(): Promise<void> {
  await page.evaluate(() => {
    const state = window as unknown as SubmitDetectState
    // 每个用例都从 0 开始计数，避免上一个用例的真实提交污染统计。
    state.__submitDetectCount = 0
    if (state.__submitDetectHooked === true) return
    state.__submitDetectHooked = true
    const api = (window as unknown as StudyNextWindow).studynext
    api.portal.onSubmitDetected(() => {
      state.__submitDetectCount = (state.__submitDetectCount ?? 0) + 1
    })
  })
}

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  await createHomeworkServer()
  writeFileSync(ATTACHMENT_PATH, `${ATTACHMENT_MARKER}\n实验附件正文\n`, 'utf8')
  writeFileSync(UNAUTHORIZED_ATTACHMENT_PATH, 'not-authorized-by-any-picker', 'utf8')

  const booted = await launchApp()
  app = booted.app
  page = booted.page
  await waitForFile(DB_PATH)
  await app.close()

  seedHomeworkData()

  const relaunched = await launchApp()
  app = relaunched.app
  page = relaunched.page
  await ensureSubmitDetectProbe()
})

test.afterAll(async () => {
  await app?.close().catch(() => undefined)
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  rmSync(DATA_DIR, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

test('单题作业：醒目入口 → 授权附件跨重开保留 → 一键上传真实附件与云端暂存且不误判最终提交', async () => {
  await ensureSubmitDetectProbe()

  // 1. 任务详情中的醒目入口卡片：重启后已从 SQLite 恢复并授权预置附件
  await openTaskDetail('E2E 单题主观作业')
  const detail = page.locator('.modal')
  const entryCard = detail.locator('.hw-stage-entry-card')
  await expect(entryCard).toBeVisible()
  await expect(entryCard).toContainText('本地草稿与一键上传提交区')
  await expect(entryCard).toContainText('已备稿')
  await expect(entryCard).toContainText('1 个附件')
  const entryButton = entryCard.getByRole('button', { name: '继续编辑并上传' })
  await expect(entryButton).toHaveClass(/ds-button--primary/)
  const entryBox = await entryCard.boundingBox()
  expect(entryBox).not.toBeNull()
  expect(entryBox!.width).toBeGreaterThan(320)
  expect(entryBox!.height).toBeGreaterThan(56)

  // 2. 打开本地作业草稿工作台：预置附件已由 getDraft() 重新登记授权
  await entryButton.click()
  const workbench = page.locator('.hw-workbench')
  await expect(workbench).toBeVisible()
  const editor = page.locator('.hw-textarea')
  await expect(editor).toBeVisible()
  await expect(page.locator('.hw-saved-hint')).toContainText('已恢复草稿')
  const seededFileRow = page.locator('.hw-file-row').first()
  await expect(seededFileRow).toBeVisible()
  await expect(seededFileRow.locator('.hw-file-name')).toHaveText(ATTACHMENT_NAME)
  await expect(seededFileRow).not.toHaveClass(/is-missing/)

  // 3. 关键回归：未通过文件选择器/拖拽授权的原始路径必须被主进程拒绝
  const rejection = await page.evaluate(
    async (input): Promise<{ ok: boolean; message: string }> => {
      const api = (window as unknown as StudyNextWindow).studynext
      const payload: HomeworkSubmissionDraftUpsertInput = {
        answers: [
          {
            questionKey: '__default__',
            questionIndex: 1,
            contentMarkdown: '伪造附件草稿',
            writeMode: 'replace',
            files: [
              {
                id: 'injected-file',
                filePath: input.rawPath,
                name: 'injected.txt',
                sizeBytes: 4,
                exists: true
              }
            ]
          }
        ],
        autoSaveCloudDraft: true
      }
      try {
        await api.homeworkSubmission.saveDraft(input.taskId, payload)
        return { ok: true, message: '' }
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) }
      }
    },
    { taskId: SINGLE_TASK_ID, rawPath: UNAUTHORIZED_ATTACHMENT_PATH }
  )
  expect(rejection.ok).toBe(false)
  expect(rejection.message).toContain('未通过文件选择器或拖拽授权')

  // 拒绝后原有草稿未被污染，预置附件仍然存在且已授权
  const afterRejection = await page.evaluate(async (taskId) => {
    const api = (window as unknown as StudyNextWindow).studynext
    const draft = await api.homeworkSubmission.getDraft(taskId)
    return (draft?.answers[0]?.files ?? []).map((file) => ({
      id: file.id,
      exists: file.exists === true
    }))
  }, SINGLE_TASK_ID)
  expect(afterRejection).toEqual([{ id: 'e2e-attachment-1', exists: true }])

  // 4. 写入含加粗/斜体/删除线的 Markdown 草稿
  const singleDraft = [
    '## 实验目的',
    '',
    `${SINGLE_DRAFT_MARKER} 观察先序遍历的访问顺序。`,
    '',
    '**加粗结论** *斜体说明* ~~旧表述~~',
    '',
    '- 步骤一：写出遍历伪代码',
    '- 步骤二：记录遍历结果',
    '',
    '参考链接：[遍历说明](https://example.com/traversal)'
  ].join('\n')
  await editor.fill(singleDraft)
  await page.getByRole('button', { name: '保存草稿' }).click()
  await expect(page.locator('.hw-saved-hint')).toHaveText('草稿已保存到本机')

  // 5. 关闭后重开确认草稿与附件都被保留
  await page.locator('.modal-close').click()
  await expect(page.locator('.modal')).toHaveCount(0)

  await openTaskDetail('E2E 单题主观作业')
  const reopenedCard = page.locator('.hw-stage-entry-card')
  await expect(reopenedCard).toContainText('已备稿')
  await expect(reopenedCard).toContainText('1 个附件')
  await reopenedCard.getByRole('button', { name: '继续编辑并上传' }).click()

  await expect(page.locator('.hw-workbench')).toBeVisible()
  await expect(page.locator('.hw-saved-hint')).toContainText('已恢复草稿')
  await expect(page.locator('.hw-textarea')).toHaveValue(singleDraft)
  const fileRow = page.locator('.hw-file-row').first()
  await expect(fileRow).toBeVisible()
  await expect(fileRow.locator('.hw-file-name')).toHaveText(ATTACHMENT_NAME)
  await expect(fileRow).not.toHaveClass(/is-missing/)

  // 6. 一键上传：空答题框 → 自动填充，真实文件通过 CDP 注入上传
  await page.getByRole('button', { name: '一键上传到提交区并去确认' }).click()

  const stagedBanner = page.locator('.portal-staged-banner')
  await expect(stagedBanner).toBeVisible({ timeout: 45_000 })
  await expect(stagedBanner).toContainText('已填入「E2E 单题主观作业」提交区')
  await expect(stagedBanner).toContainText('并暂时保存')
  await expect(stagedBanner).toContainText('已填入')
  await expect(page.locator('.portal-overlay')).toBeVisible()

  // 6. 服务器端确认真实文件与 saveWork（云端暂存）请求
  const uploadRequests = requests.filter((item) =>
    item.path.startsWith('/upload-ans/ueditorupload/attachment')
  )
  expect(uploadRequests.length).toBeGreaterThan(0)
  const uploadRequest = uploadRequests[0]!
  expect(uploadRequest.contentType).toContain('multipart/form-data')
  expect(uploadRequest.body).toContain(ATTACHMENT_NAME)
  expect(uploadRequest.body).toContain(ATTACHMENT_MARKER)

  const saveWorkRequests = requests.filter((item) =>
    item.path.startsWith('/mooc-ans/work/addStudentWorkNewWeb')
  )
  expect(saveWorkRequests.length).toBeGreaterThan(0)
  expect(saveWorkRequests[0]!.path).toContain('saveStatus=1')
  expect(decodeURIComponent(saveWorkRequests[0]!.body)).toContain(SINGLE_DRAFT_MARKER)
  expect(decodeURIComponent(saveWorkRequests[0]!.body)).toContain('attach-iframe')

  // 7. WebContentsView 内的 UEditor 已填好转换后的 HTML 与附件 iframe
  const editorContent = await readPortalEditorContent('answer1001')
  expect(editorContent).not.toBeNull()
  expect(editorContent).toContain('<h3>实验目的</h3>')
  expect(editorContent).toContain(SINGLE_DRAFT_MARKER)
  // 行内 Markdown 递归解析（曾经的死循环缺陷）必须在真实页面中正确渲染
  expect(editorContent).toContain('<strong>加粗结论</strong>')
  expect(editorContent).toContain('<em>斜体说明</em>')
  expect(editorContent).toContain('<del>旧表述</del>')
  expect(editorContent).toContain('<ul><li>步骤一：写出遍历伪代码</li>')
  expect(editorContent).toContain('attach-iframe')
  expect(editorContent).toContain('objectid="obj-e2e-1"')
  expect(editorContent).toContain(`filename="${ATTACHMENT_NAME}"`)

  // 8. 关键回归：saveWork 暂存不得触发“最终提交”检测，也不得冲掉确认横幅
  await page.waitForTimeout(2_500)
  expect(await readSubmitDetectCount()).toBe(0)
  await expect(stagedBanner).toBeVisible()
  await expect(page.locator('.toast', { hasText: '已检测到作业提交结果' })).toHaveCount(0)

  // 9. 点击真实「提交」按钮（云端草稿窗口之外的真实 POST）必须被识别为最终提交
  const submitClicked = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    const view = win?.contentView.children.find((child) => 'webContents' in child) as
      | WebContentsView
      | undefined
    if (!view || view.webContents.isDestroyed()) return false
    const clicked = (await view.webContents.executeJavaScript(
      `(() => {
        const button = document.getElementById('studynext-submit');
        if (!button) return false;
        button.click();
        return true;
      })()`
    )) as unknown
    return clicked === true
  })
  expect(submitClicked).toBe(true)

  await expect.poll(() => readSubmitDetectCount(), { timeout: 20_000 }).toBeGreaterThanOrEqual(1)

  const submitRequests = requests.filter(
    (item) =>
      item.path.startsWith('/mooc-ans/work/addStudentWorkNewWeb') &&
      !item.path.includes('saveStatus=1')
  )
  expect(submitRequests.length).toBeGreaterThan(0)
  // 提交被识别后应用会清掉“已暂存”横幅：统一 webRequest 派发器区分了两类请求
  await expect(page.locator('.portal-staged-banner')).toHaveCount(0, { timeout: 20_000 })

  await page.locator('.portal-return-btn').click()
  await expect(page.locator('.portal-overlay')).toHaveCount(0)
})

test('多题作业：老师模板 needs_review、分题展示、载入模板与确认暂存（可从关联笔记直送）', async () => {
  await ensureSubmitDetectProbe()

  // 1. 从课程学习笔记把正文直送到作业提交准备区
  await page.locator('.studio-pill-item', { hasText: '课程' }).click()
  await expect(page.locator('.studio-course-shell')).toBeVisible()
  await page.locator('.course-rail-item', { hasText: COURSE_NAME }).click()
  await page.getByRole('tab', { name: /学习笔记/ }).click()
  await expect(page.locator('.nb-shell')).toBeVisible()

  const noteItem = page.locator('.nb-note-item', { hasText: NOTE_TITLE })
  await expect(noteItem).toBeVisible()
  await noteItem.click()
  await expect(page.locator('.nb-title-input')).toHaveValue(NOTE_TITLE)

  const sendButton = page.locator('.nb-send-hw-btn')
  await expect(sendButton).toContainText('发送到作业提交区')
  await sendButton.click()

  const workbench = page.locator('.hw-workbench')
  await expect(workbench).toBeVisible()
  const editor = page.locator('.hw-textarea')
  await expect(editor).toHaveValue(new RegExp(NOTE_MARKER))

  // 2. 审阅指纹：多题 + 老师模板的探测结果必须确定可复现
  const probeSnapshot = await page.evaluate(async (taskId) => {
    const api = (window as unknown as StudyNextWindow).studynext
    const first = await api.homeworkSubmission.probePage(taskId)
    const second = await api.homeworkSubmission.probePage(taskId)
    return {
      firstFingerprint: first.probeFingerprint,
      secondFingerprint: second.probeFingerprint,
      questionKeys: first.questions.map((question) => question.questionKey),
      existingFlags: first.questions.map((question) => question.hasExistingContent),
      objectiveQuestionCount: first.objectiveQuestionCount,
      canSaveCloudDraft: first.canSaveCloudDraft
    }
  }, MULTI_TASK_ID)
  expect(probeSnapshot.firstFingerprint).toMatch(/^v1:2:[0-9a-f]{8}:\d+$/)
  expect(probeSnapshot.secondFingerprint).toBe(probeSnapshot.firstFingerprint)
  expect(probeSnapshot.questionKeys).toEqual(['answer2001', 'answer2002'])
  expect(probeSnapshot.existingFlags).toEqual([true, false])
  expect(probeSnapshot.objectiveQuestionCount).toBe(1)
  expect(probeSnapshot.canSaveCloudDraft).toBe(true)

  // 2.1 审阅指纹过期 → 即使 confirmedReview: true 也必须重新回到 needs_review
  const staleStage = await page.evaluate(
    async (input) => {
      const api = (window as unknown as StudyNextWindow).studynext
      const result = await api.homeworkSubmission.stageToPortal({
        taskId: input.taskId,
        confirmedReview: true,
        reviewedFingerprint: 'v1:2:deadbeef:1',
        autoSaveCloudDraft: false,
        answers: [
          {
            questionKey: '__default__',
            contentMarkdown: input.marker,
            writeMode: 'replace',
            fileIds: [],
            filePaths: []
          }
        ]
      })
      return {
        status: result.status,
        reasons: result.reviewReasons ?? [],
        filledQuestionCount: result.filledQuestionCount
      }
    },
    { taskId: MULTI_TASK_ID, marker: NOTE_MARKER }
  )
  expect(staleStage.status).toBe('needs_review')
  expect(staleStage.reasons).toEqual(['multiple_questions', 'existing_content'])
  expect(staleStage.filledQuestionCount).toBe(0)

  // 3. 一键上传 → 主进程探测后返回 needs_review：两题分题展示 + 老师模板可见
  await page.getByRole('button', { name: '一键上传到提交区并去确认' }).click()
  const reviewBanner = page.locator('.hw-review-banner')
  await expect(reviewBanner).toBeVisible({ timeout: 30_000 })
  await expect(reviewBanner).toContainText('2 道主观题')
  await expect(reviewBanner).toContainText('请逐题核对作答正文与待交文件')
  // 多题 + 老师模板：两个 reviewReason 必须同时展示
  await expect(reviewBanner).toContainText('目标答题框中已有内容（如老师模板或云端草稿）')
  await expect(page.locator('.toast', { hasText: '检测到 2 道主观题' })).toBeVisible()
  await expect(page.getByRole('button', { name: '确认上传并暂存，去提交' })).toBeVisible()

  const tabs = page.locator('.hw-question-tabs .hw-question-tab')
  await expect(tabs).toHaveCount(2)
  await expect(tabs.nth(0)).toContainText('第 1 题 · 简答题')
  await expect(tabs.nth(1)).toContainText('第 2 题 · 论述题')

  await expect(page.locator('.hw-objective-hint')).toBeVisible()
  await expect(page.locator('.hw-objective-hint')).toContainText('1')

  const template = page.locator('.hw-template-pre')
  await expect(template).toContainText('实验目的：请填写')
  await expect(template).toContainText('实验结论：请填写')

  // 探测到答题框已有老师模板时，第 1 题默认使用“追加”模式
  const appendMode = page.locator('.hw-template-mode-row [role="radio"]', {
    hasText: '追加到原内容末尾'
  })
  await expect(appendMode).toHaveAttribute('aria-checked', 'true')

  // 3. 载入模板到编辑区 → 自动切换为“覆盖原内容”
  await page.getByRole('button', { name: '载入模板到编辑区' }).click()
  await expect(editor).toHaveValue(/实验目的：请填写/)
  const replaceMode = page.locator('.hw-template-mode-row [role="radio"]', {
    hasText: '覆盖原内容'
  })
  await expect(replaceMode).toHaveAttribute('aria-checked', 'true')

  // 4. 切到第 2 题：读取前写入的默认草稿已保留在第 1 题，可一键转移
  await tabs.nth(1).click()
  await expect(page.locator('.hw-carryover-bar')).toBeVisible()
  await expect(page.locator('.hw-carryover-bar')).toContainText('已保留在第 1 题')
  await expect(editor).toHaveValue('')
  await editor.fill(
    ['### 实验结论', '', `${SECOND_DRAFT_MARKER} 结论：先序遍历与线性结构无关。`].join('\n')
  )
  await expect(page.locator('.hw-question-tab').nth(1)).toContainText('已填')

  // 本题清空只影响第 2 题；撤销后再验证整份清空的取消 / 确认 / 恢复。
  const secondDraftBeforeClear = await editor.inputValue()
  await page.getByRole('button', { name: '清空本题', exact: true }).click()
  await expect(editor).toHaveValue('')
  await tabs.nth(0).click()
  await expect(editor).toHaveValue(/实验目的：请填写/)
  await page.getByRole('button', { name: '撤销清空' }).click()
  await tabs.nth(1).click()
  await expect(editor).toHaveValue(secondDraftBeforeClear)

  await page.getByRole('button', { name: '清空整份草稿' }).click()
  const confirmClear = page.getByRole('dialog', { name: '清空整份草稿？' })
  await expect(confirmClear).toContainText('涉及 2 题 · 有正文 2 题')
  await expect(confirmClear.getByRole('button', { name: '取消', exact: true })).toBeFocused()
  await confirmClear.getByRole('button', { name: '取消', exact: true }).click()
  await expect(editor).toHaveValue(secondDraftBeforeClear)

  await page.getByRole('button', { name: '清空整份草稿' }).click()
  await confirmClear.getByRole('button', { name: '确认清空' }).click()
  await expect(page.getByText('已清空整份作业本地草稿').first()).toBeVisible()
  await expect(editor).toHaveValue('')
  await page.getByRole('button', { name: '撤销清空' }).click()
  await tabs.nth(1).click()
  await expect(editor).toHaveValue(secondDraftBeforeClear)

  // 5. 确认上传并暂存（带 reviewedFingerprint，指纹未变所以直接通过）
  await page.getByRole('button', { name: '确认上传并暂存，去提交' }).click()
  const stagedBanner = page.locator('.portal-staged-banner')
  await expect(stagedBanner).toBeVisible({ timeout: 45_000 })
  await expect(stagedBanner).toContainText('已填入「E2E 多题主观作业」提交区')
  await expect(stagedBanner).toContainText('已填入 2 道题正文')
  await expect(page.locator('.portal-overlay')).toBeVisible()

  const firstAnswer = await readPortalEditorContent('answer2001')
  expect(firstAnswer).not.toBeNull()
  expect(firstAnswer).toContain('实验目的：请填写')
  expect(firstAnswer).toContain('<br/>')
  expect(firstAnswer).not.toContain(NOTE_MARKER)

  const secondAnswer = await readPortalEditorContent('answer2002')
  expect(secondAnswer).not.toBeNull()
  expect(secondAnswer).toContain('<h4>实验结论</h4>')
  expect(secondAnswer).toContain(SECOND_DRAFT_MARKER)

  const multiSaveRequests = requests.filter(
    (item) =>
      item.path.startsWith('/mooc-ans/work/addStudentWorkNewWeb') &&
      decodeURIComponent(item.body).includes(SECOND_DRAFT_MARKER)
  )
  expect(multiSaveRequests.length).toBeGreaterThan(0)
  expect(multiSaveRequests.every((item) => item.path.includes('saveStatus=1'))).toBe(true)

  // 6. 暂存同样不能误触发最终提交检测
  await page.waitForTimeout(2_000)
  expect(await readSubmitDetectCount()).toBe(0)
  await expect(stagedBanner).toBeVisible()

  // 7. 暂存后的题目探测时间戳会被记录，证明多题流程真正走完了一次暂存
  const draftState = await page.evaluate(async (taskId) => {
    const api = (window as unknown as StudyNextWindow).studynext
    const draft = await api.homeworkSubmission.getDraft(taskId)
    return {
      lastProbedAt: draft?.lastProbedAt ?? null,
      lastStagedAt: draft?.lastStagedAt ?? null,
      answerKeys: (draft?.answers ?? []).map((answer) => answer.questionKey)
    }
  }, MULTI_TASK_ID)
  expect(draftState.lastProbedAt).not.toBeNull()
  expect(draftState.lastStagedAt).not.toBeNull()
  expect(draftState.answerKeys).toEqual(['answer2001', 'answer2002'])

  await page.locator('.portal-return-btn').click()
  await expect(page.locator('.portal-overlay')).toHaveCount(0)
})
