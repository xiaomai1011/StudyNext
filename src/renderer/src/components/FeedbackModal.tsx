import { useMemo, useState, type JSX } from 'react'
import {
  Bug,
  ChevronDown,
  Copy,
  ExternalLink,
  FileCode2,
  LifeBuoy,
  MessageSquarePlus,
  ShieldCheck,
  Sparkles
} from 'lucide-react'
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_QUICK_CHECKS,
  GITHUB_REPO_ISSUES_URL,
  buildFeedbackIssueDraft,
  getFeedbackCategoryMeta,
  type FeedbackCategory,
  type FeedbackEnvironmentContext
} from '@shared/feedback'
import { errorMessage } from '../lib/format'
import { Modal } from './Modal'
import type { ToastKind } from './ToastStack'

const CATEGORY_ICON: Record<FeedbackCategory, typeof Bug> = {
  bug: Bug,
  jwxt_adapter: FileCode2,
  platform_request: Sparkles,
  question: LifeBuoy
}

const PLATFORM_LABEL: Record<string, string> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux'
}

const THEME_LABEL: Record<string, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色'
}

const TITLE_MAX_LENGTH = 100

function labelOf(map: Record<string, string>, key: string, fallback: string): string {
  return Object.hasOwn(map, key) ? (map[key] ?? fallback) : fallback
}

export interface FeedbackModalProps {
  /** 实时脱敏运行环境（零隐私枚举，绝不含账号 / 学号 / 域名）。 */
  env: FeedbackEnvironmentContext
  onClose: () => void
  notify: (kind: ToastKind, message: string) => void
  /** 教务连接器是否已配置；未配置时「导出教务脱敏 DOM 骨架」改为跳转设置页教务卡片。 */
  jwxtConfigured?: boolean | undefined
  onOpenJwxtSkeleton?: (() => void) | undefined
}

/**
 * 「问题反馈与提 Issue」弹窗：零隐私预填 + 一键直达 GitHub。
 *
 * 表单内容始终留在本机，只有点击主按钮才会打开预填好的 GitHub 新建 Issue 页面；
 * 脱敏环境信息由 `buildFeedbackIssueDraft` 统一生成，组件内不拼接任何隐私字段。
 */
export function FeedbackModal({
  env,
  onClose,
  notify,
  jwxtConfigured = false,
  onOpenJwxtSkeleton
}: FeedbackModalProps): JSX.Element {
  const [category, setCategory] = useState<FeedbackCategory>('bug')
  const [title, setTitle] = useState('')
  const [detail, setDetail] = useState('')
  const [steps, setSteps] = useState('')
  const [exportingDiagnostics, setExportingDiagnostics] = useState(false)
  const [hasDiagnosticsExported, setHasDiagnosticsExported] = useState(false)

  const meta = getFeedbackCategoryMeta(category)
  const draft = useMemo(
    () =>
      buildFeedbackIssueDraft({
        category,
        title,
        detail,
        steps,
        env,
        hasDiagnosticsExported
      }),
    [category, title, detail, steps, env, hasDiagnosticsExported]
  )

  const version = String(env.appVersion ?? '').replace(/^v/i, '')
  const pills = [
    `版本 ${version ? `v${version}` : '未知'}`,
    labelOf(PLATFORM_LABEL, String(env.platform ?? ''), '未知系统'),
    `${labelOf(THEME_LABEL, String(env.theme ?? ''), '跟随系统')} · ${Math.round(
      (Number.isFinite(env.uiZoom) ? env.uiZoom : 1) * 100
    )}%`,
    env.chaoxingConnected ? '学习通 已连接' : '学习通 未连接',
    env.unipusConnected ? 'U校园 已连接' : 'U校园 未连接',
    env.jwxtAdapterKind === 'none' ? '教务 未连接' : `教务 ${env.jwxtAdapterKind}`
  ]
  const showSkeletonAction =
    Boolean(onOpenJwxtSkeleton) && (jwxtConfigured || category === 'jwxt_adapter')

  const copyToClipboard = async (text: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }

  const handleCopyTemplate = async (): Promise<void> => {
    const copied = await copyToClipboard(draft.markdown)
    if (copied) notify('success', '已复制脱敏反馈模板')
    else notify('error', '复制失败，请检查剪贴板权限后重试')
  }

  const handleOpenGithub = async (): Promise<void> => {
    if (draft.urlBodyTruncated && (await copyToClipboard(draft.markdown))) {
      notify('info', '已复制完整反馈内容并打开 GitHub，如正文较长可直接 Ctrl+V 粘贴')
    }
    try {
      await window.studynext.app.openExternal(draft.githubUrl)
    } catch (error) {
      notify('error', errorMessage(error))
    }
  }

  const handleExportDiagnostics = async (): Promise<void> => {
    setExportingDiagnostics(true)
    try {
      const result = await window.studynext.diagnostics.exportBundle()
      if (result.saved && result.filePath) {
        setHasDiagnosticsExported(true)
        notify('success', `已导出脱敏诊断包：${result.filePath}`)
      }
    } catch (error) {
      notify('error', errorMessage(error))
    } finally {
      setExportingDiagnostics(false)
    }
  }

  const handleOpenSkeleton = (): void => {
    onClose()
    onOpenJwxtSkeleton?.()
  }

  return (
    <Modal
      wide
      title="问题反馈与提 Issue"
      subtitle="自动附带脱敏运行环境（不含账号、学号与域名），10 秒提交高质量反馈"
      onClose={onClose}
      footer={
        <div className="fb-footer">
          <button
            type="button"
            className="btn small ghost"
            onClick={() => void window.studynext.app.openExternal(GITHUB_REPO_ISSUES_URL)}
          >
            <ExternalLink size={13} /> 查看全部 Issues
          </button>
          <div className="fb-footer-right">
            <button type="button" className="btn small" onClick={() => void handleCopyTemplate()}>
              <Copy size={13} /> 复制完整模板
            </button>
            <button
              type="button"
              className="btn small primary"
              onClick={() => void handleOpenGithub()}
            >
              <MessageSquarePlus size={13} /> 前往 GitHub 预填提 Issue
            </button>
          </div>
        </div>
      }
    >
      <div className="fb-modal">
        <div className="fb-cats" role="group" aria-label="反馈类型">
          {FEEDBACK_CATEGORIES.map((item) => {
            const Icon = CATEGORY_ICON[item.id]
            const active = item.id === category
            return (
              <button
                key={item.id}
                type="button"
                className="fb-cat"
                aria-pressed={active}
                onClick={() => setCategory(item.id)}
              >
                <Icon size={15} className="fb-cat-icon" aria-hidden="true" />
                <span className="fb-cat-copy">
                  <span className="fb-cat-title">{item.label}</span>
                  <span className="fb-cat-desc">{item.summary}</span>
                </span>
              </button>
            )
          })}
        </div>

        <details className="fb-quick">
          <summary>
            <ChevronDown size={13} className="fb-quick-chevron" aria-hidden="true" />3
            秒自查：先排除 {FEEDBACK_QUICK_CHECKS.length} 个高频故障
          </summary>
          <ul className="fb-quick-list">
            {FEEDBACK_QUICK_CHECKS.map((check) => (
              <li key={check.id} className="fb-quick-item">
                <strong>{check.title}</strong>
                <span>{check.detail}</span>
              </li>
            ))}
          </ul>
        </details>

        <label className="fb-field">
          <span className="fb-label">标题</span>
          <input
            type="text"
            className="fb-input"
            value={title}
            maxLength={TITLE_MAX_LENGTH}
            placeholder={meta.titlePlaceholder}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>

        <label className="fb-field">
          <span className="fb-label">现象与建议</span>
          <textarea
            className="fb-textarea"
            value={detail}
            placeholder={meta.detailPlaceholder}
            onChange={(event) => setDetail(event.target.value)}
          />
        </label>

        {category === 'bug' ? (
          <label className="fb-field">
            <span className="fb-label">复现步骤（可选）</span>
            <textarea
              className="fb-textarea fb-textarea-sm"
              value={steps}
              placeholder="1. 打开 StudyNext 并登录  2. 进入相关页面  3. 描述观察到的现象"
              onChange={(event) => setSteps(event.target.value)}
            />
          </label>
        ) : null}

        <div className="fb-env">
          <div className="fb-env-pills">
            {pills.map((pill) => (
              <span key={pill} className="fb-pill">
                {pill}
              </span>
            ))}
          </div>
          <p className="fb-privacy">
            <ShieldCheck size={13} aria-hidden="true" />
            零隐私：不含密码、学号、姓名与学校域名
          </p>
          <div className="fb-attach">
            <button
              type="button"
              className="btn small"
              disabled={exportingDiagnostics}
              onClick={() => void handleExportDiagnostics()}
            >
              <ShieldCheck size={13} />
              {exportingDiagnostics ? '导出中…' : '导出脱敏诊断包 (.json)'}
            </button>
            {showSkeletonAction ? (
              <button type="button" className="btn small ghost" onClick={handleOpenSkeleton}>
                <FileCode2 size={13} /> 导出教务脱敏 DOM 骨架
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  )
}
