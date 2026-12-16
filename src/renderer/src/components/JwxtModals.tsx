import { useState, type JSX } from 'react'
import {
  AlertTriangle,
  Copy,
  ExternalLink,
  FileCode2,
  LogOut,
  RefreshCw,
  Save,
  ShieldAlert
} from 'lucide-react'
import type {
  JwxtCaptureKind,
  JwxtModulePayload,
  JwxtModuleResult,
  JwxtPagePreview,
  JwxtRedactedSkeletonReport,
  JwxtUntrustedDomain
} from '@shared/jwxt-contract'
import { Modal } from './Modal'

const CAPTURE_KIND_OPTIONS: ReadonlyArray<{ value: JwxtCaptureKind; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'schedule', label: '课表' },
  { value: 'grades', label: '成绩' },
  { value: 'exams', label: '考试' },
  { value: 'academicProgress', label: '学业进度' }
]

const DETECTED_KIND_LABEL: Record<Exclude<JwxtCaptureKind, 'auto'>, string> = {
  schedule: '课表',
  grades: '成绩',
  exams: '考试',
  academicProgress: '学业进度'
}

const PREVIEW_ROW_LIMIT = 8

function validData<T>(result: JwxtModuleResult<T> | undefined): T | null {
  return result?.state === 'valid' ? result.data : null
}

/** 从通用抓取载荷里抽取最多 8 行可读摘要（课程名 / 成绩 / 考场 / 培养方案分类）。 */
export function jwxtPreviewRows(preview: JwxtPagePreview | null): string[] {
  if (!preview) return []
  const payload: JwxtModulePayload = preview.payload
  const rows: string[] = []
  const detected = preview.detectedKind
  const order: Array<Exclude<JwxtCaptureKind, 'auto'>> = detected
    ? [
        detected,
        ...(['schedule', 'grades', 'exams', 'academicProgress'] as const).filter(
          (kind) => kind !== detected
        )
      ]
    : ['schedule', 'grades', 'exams', 'academicProgress']

  for (const kind of order) {
    if (rows.length >= PREVIEW_ROW_LIMIT) break
    if (kind === 'schedule') {
      const data = validData(payload.schedule)
      for (const course of data?.courses ?? []) {
        if (rows.length >= PREVIEW_ROW_LIMIT) break
        rows.push([course.name, course.teacher].filter(Boolean).join(' · '))
      }
    } else if (kind === 'grades') {
      const data = validData(payload.grades)
      for (const grade of data ?? []) {
        if (rows.length >= PREVIEW_ROW_LIMIT) break
        rows.push([grade.courseName, grade.score].filter(Boolean).join(' · '))
      }
    } else if (kind === 'exams') {
      const data = validData(payload.exams)
      for (const exam of data ?? []) {
        if (rows.length >= PREVIEW_ROW_LIMIT) break
        rows.push(
          [exam.courseName || exam.title, exam.startAt, exam.location, exam.seatNumber]
            .filter(Boolean)
            .join(' · ')
        )
      }
    } else {
      const data = validData(payload.academicProgress)
      for (const item of data ?? []) {
        if (rows.length >= PREVIEW_ROW_LIMIT) break
        rows.push(`${item.category} · ${item.earnedCredits}/${item.requiredCredits} 学分`)
      }
    }
  }
  return rows
}

export interface JwxtModalsProps {
  untrustedDomain: JwxtUntrustedDomain | null
  onDismissUntrustedDomain: () => void
  onTrustDomain: (hostname: string) => void
  trustBusy: boolean
  captureOpen: boolean
  captureKind: JwxtCaptureKind
  capturePreview: JwxtPagePreview | null
  captureLoading: boolean
  captureCommitting: boolean
  captureError: string | null
  onCloseCapture: () => void
  onSelectCaptureKind: (kind: JwxtCaptureKind) => void
  onConfirmCapture: () => void
  onOpenJwxtPage: () => void
  logoutOpen: boolean
  logoutBusy: boolean
  onCloseLogout: () => void
  onConfirmLogout: (options: { clearLocalData: boolean }) => void
  skeletonOpen: boolean
  skeletonReport: JwxtRedactedSkeletonReport | null
  skeletonLoading: boolean
  skeletonSaving: boolean
  skeletonError: string | null
  onCloseSkeleton: () => void
  onOpenSkeleton: () => void
  onRerunSkeleton: () => void
  onSaveSkeletonFile: (format: 'json' | 'markdown') => void
  onCopySkeletonIssue: () => void
}

const SKELETON_TABS: ReadonlyArray<{ value: 'issue' | 'json'; label: string }> = [
  { value: 'issue', label: 'GitHub Issue 模板' },
  { value: 'json', label: '完整脱敏 JSON' }
]

/** 教务系统（JWXT）的四个只读弹窗：未信任域名 / 当前页抓取预览 / 退出教务 / 脱敏 DOM 骨架审计。 */
export function JwxtModals({
  untrustedDomain,
  onDismissUntrustedDomain,
  onTrustDomain,
  trustBusy,
  captureOpen,
  captureKind,
  capturePreview,
  captureLoading,
  captureCommitting,
  captureError,
  onCloseCapture,
  onSelectCaptureKind,
  onConfirmCapture,
  onOpenJwxtPage,
  logoutOpen,
  logoutBusy,
  onCloseLogout,
  onConfirmLogout,
  skeletonOpen,
  skeletonReport,
  skeletonLoading,
  skeletonSaving,
  skeletonError,
  onCloseSkeleton,
  onOpenSkeleton,
  onRerunSkeleton,
  onSaveSkeletonFile,
  onCopySkeletonIssue
}: JwxtModalsProps): JSX.Element {
  const [clearLocalData, setClearLocalData] = useState(false)
  const [skeletonTab, setSkeletonTab] = useState<'issue' | 'json'>('issue')
  const previewRows = jwxtPreviewRows(capturePreview)
  const canConfirmCapture = Boolean(capturePreview?.detectedKind) && !captureLoading
  // 未识别到表格或读取报错时，才提示可以导出脱敏骨架反馈适配。
  const showSkeletonShortcut =
    Boolean(captureError) || Boolean(capturePreview && !capturePreview.detectedKind)
  const skeletonPreview =
    skeletonTab === 'issue'
      ? (skeletonReport?.issueMarkdown ?? '')
      : (skeletonReport?.skeletonJson ?? '')

  return (
    <>
      {untrustedDomain ? (
        <Modal
          title="确认教务跳转域名"
          subtitle="隔离的教务登录窗口尝试跳转到新的域名"
          closeOnEscape={!trustBusy}
          onClose={onDismissUntrustedDomain}
          footer={
            <>
              <span className="spacer" />
              <button
                type="button"
                className="btn"
                onClick={onDismissUntrustedDomain}
                disabled={trustBusy}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => onTrustDomain(untrustedDomain.hostname)}
                disabled={trustBusy}
              >
                <ShieldAlert size={13} /> {trustBusy ? '正在信任…' : '信任并继续'}
              </button>
            </>
          }
        >
          <div className="jwxt-modal">
            <p className="confirm-copy">
              隔离的教务登录窗口尝试跳转到 <code>{untrustedDomain.origin}</code>
              。这通常是学校的统一身份认证（CAS / SSO）或 WebVPN 入口，StudyNext
              不会自动跟随到未确认的域名。
            </p>
            <div className="jwxt-modal-origin">
              <span>目标地址</span>
              <strong>{untrustedDomain.displayUrl || untrustedDomain.origin}</strong>
            </div>
            <p className="confirm-copy">
              是否在本次工作区的教务会话中信任域名 <strong>{untrustedDomain.hostname}</strong>
              ？信任后该域名及其子域的跳转会被放行，随时可以在设置中移除。
            </p>
          </div>
        </Modal>
      ) : null}

      {captureOpen ? (
        <Modal
          title="抓取当前教务页面（通用兜底）"
          subtitle="读取隔离窗口里你已打开的教务页面，只读解析后导入本地缓存"
          closeOnEscape={!captureCommitting}
          onClose={onCloseCapture}
          footer={
            <>
              <span className="spacer" />
              <button
                type="button"
                className="btn"
                onClick={onCloseCapture}
                disabled={captureCommitting}
              >
                取消
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={onConfirmCapture}
                disabled={!canConfirmCapture || captureCommitting}
              >
                {captureCommitting ? '正在导入…' : '确认导入到 StudyNext'}
              </button>
            </>
          }
        >
          <div className="jwxt-modal">
            <div className="jwxt-capture-kinds" role="group" aria-label="抓取类型">
              {CAPTURE_KIND_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={
                    captureKind === option.value ? 'jwxt-capture-kind active' : 'jwxt-capture-kind'
                  }
                  aria-pressed={captureKind === option.value}
                  onClick={() => onSelectCaptureKind(option.value)}
                  disabled={captureLoading || captureCommitting}
                >
                  {option.label}
                </button>
              ))}
              <button
                type="button"
                className="btn small jwxt-capture-rerun"
                onClick={() => onSelectCaptureKind(captureKind)}
                disabled={captureLoading || captureCommitting}
              >
                <RefreshCw size={13} className={captureLoading ? 'spin' : undefined} /> 重新读取
              </button>
            </div>

            {captureLoading ? (
              <div className="jwxt-capture-status" role="status">
                <RefreshCw size={13} className="spin" aria-hidden="true" />
                <span>正在读取当前教务页面…</span>
              </div>
            ) : captureError ? (
              <div className="jwxt-capture-status is-error" role="alert">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>{captureError}</span>
                <button
                  type="button"
                  className="btn small"
                  onClick={onOpenJwxtPage}
                  disabled={captureCommitting}
                >
                  <ExternalLink size={13} /> 打开教务页面
                </button>
              </div>
            ) : capturePreview ? (
              <div className="jwxt-capture-preview">
                <div className="jwxt-capture-preview-head">
                  <span className="jwxt-capture-summary">{capturePreview.summary}</span>
                  {capturePreview.detectedKind ? (
                    <span className="jwxt-capture-detected">
                      {DETECTED_KIND_LABEL[capturePreview.detectedKind]}
                    </span>
                  ) : (
                    <span className="jwxt-capture-detected is-empty">未识别到教务数据</span>
                  )}
                </div>
                {previewRows.length > 0 ? (
                  <ul className="jwxt-capture-preview-list">
                    {previewRows.map((row, index) => (
                      <li key={`${index}-${row}`}>{row}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="jwxt-capture-empty">
                    当前页面没有解析出可导入的数据；请先在隔离窗口打开对应的教务页面，再点击「重新读取」。
                  </p>
                )}
              </div>
            ) : (
              <p className="jwxt-capture-empty">点击「重新读取」解析当前教务页面。</p>
            )}
            {showSkeletonShortcut ? (
              <div className="jwxt-capture-kinds">
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    onCloseCapture()
                    onOpenSkeleton()
                  }}
                  disabled={captureCommitting}
                  title="剥离学号、姓名与真实数据后导出当前页面的 DOM 骨架，用于提 Issue 适配新学校"
                >
                  <FileCode2 size={13} /> 导出脱敏 DOM 骨架反馈适配
                </button>
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}

      {logoutOpen ? (
        <Modal
          title="退出教务系统"
          subtitle="隔离会话会被立即清除，StudyNext 不会保存你的教务密码"
          closeOnEscape={!logoutBusy}
          onClose={onCloseLogout}
          footer={
            <>
              <span className="spacer" />
              <button type="button" className="btn" onClick={onCloseLogout} disabled={logoutBusy}>
                取消
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => onConfirmLogout({ clearLocalData })}
                disabled={logoutBusy}
              >
                <LogOut size={13} /> {logoutBusy ? '正在退出…' : '确认退出'}
              </button>
            </>
          }
        >
          <div className="jwxt-modal">
            <p className="confirm-copy">
              退出后 StudyNext 不再读取教务系统，直到你在隔离窗口重新登录。
            </p>
            <label className="unipus-logout-option">
              <input
                type="checkbox"
                checked={clearLocalData}
                disabled={logoutBusy}
                onChange={(event) => setClearLocalData(event.target.checked)}
              />
              <span>
                同时清除本机缓存的教务数据（将恢复学习通原课表与考场字段，并删除离线成绩与学分缓存）
              </span>
            </label>
            {clearLocalData ? (
              <div className="confirm-warning">
                <AlertTriangle size={13} style={{ verticalAlign: '-2px', marginRight: 6 }} />
                已导入的教务课表、成绩、考试与培养方案会从本机删除，且无法撤销。
              </div>
            ) : (
              <div className="unipus-logout-hint">
                不勾选时保留本地缓存，重新登录后可继续查看离线成绩与学分。
              </div>
            )}
          </div>
        </Modal>
      ) : null}

      {skeletonOpen ? (
        <Modal
          wide
          title="导出脱敏 DOM 骨架（社区跨校适配）"
          subtitle="零 PII：只保留页面结构与表头，发送前你可以逐项核验下方摘要"
          closeOnEscape={!skeletonLoading && !skeletonSaving}
          onClose={onCloseSkeleton}
          footer={
            <>
              <span className="spacer" />
              <button
                type="button"
                className="btn"
                onClick={onRerunSkeleton}
                disabled={skeletonLoading || skeletonSaving}
              >
                <RefreshCw size={13} className={skeletonLoading ? 'spin' : undefined} /> 重新采集
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => onSaveSkeletonFile('json')}
                disabled={!skeletonReport || skeletonLoading || skeletonSaving}
              >
                <Save size={13} /> {skeletonSaving ? '正在保存…' : '保存 JSON'}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={onCopySkeletonIssue}
                disabled={!skeletonReport || skeletonLoading}
              >
                <Copy size={13} /> 复制 Issue 模板
              </button>
            </>
          }
        >
          <div className="jwxt-modal">
            {skeletonLoading ? (
              <div className="jwxt-capture-status" role="status">
                <RefreshCw size={13} className="spin" aria-hidden="true" />
                <span>正在采集当前教务页面的脱敏 DOM 骨架…</span>
              </div>
            ) : skeletonError ? (
              <div className="jwxt-capture-status is-error" role="alert">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>{skeletonError}</span>
                <button type="button" className="btn small" onClick={onOpenJwxtPage}>
                  <ExternalLink size={13} /> 打开教务页面
                </button>
                <button type="button" className="btn small" onClick={onRerunSkeleton}>
                  <RefreshCw size={13} /> 重新采集
                </button>
              </div>
            ) : null}

            {skeletonReport ? (
              <>
                <div className="jwxt-skeleton-stats">
                  <span>
                    识别厂商：<strong>{skeletonReport.detectedVendorHint}</strong>
                  </span>
                  <span>
                    已替换 <strong>{skeletonReport.redactionSummary.maskedCells}</strong>{' '}
                    个数据单元格
                  </span>
                  <span>
                    已剥离 <strong>{skeletonReport.redactionSummary.strippedInputValues}</strong>{' '}
                    个表单值
                  </span>
                  <span>
                    已移除 <strong>{skeletonReport.redactionSummary.strippedScripts}</strong>{' '}
                    段脚本/样式
                  </span>
                  <span>
                    脱敏路径：<code>{skeletonReport.pagePath}</code>
                  </span>
                </div>
                <div className="jwxt-capture-kinds" role="group" aria-label="预览内容">
                  {SKELETON_TABS.map((tab) => (
                    <button
                      key={tab.value}
                      type="button"
                      className={
                        skeletonTab === tab.value ? 'jwxt-capture-kind active' : 'jwxt-capture-kind'
                      }
                      aria-pressed={skeletonTab === tab.value}
                      onClick={() => setSkeletonTab(tab.value)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <pre className="jwxt-skeleton-pre">{skeletonPreview}</pre>
              </>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </>
  )
}
