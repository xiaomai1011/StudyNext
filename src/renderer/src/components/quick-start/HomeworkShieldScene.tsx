import { useEffect, useState, type JSX } from 'react'
import { BellRing, Clock3, Eye, EyeOff, ShieldCheck } from 'lucide-react'
import { BrandMark } from '../BrandMark'

export interface HomeworkShieldSceneProps {
  phase: number
  onInteract: () => void
}

const SCORES: readonly { course: string; score: string }[] = [
  { course: '高等数学Ⅰ', score: '93' },
  { course: '数据结构与算法', score: '88' }
]

const FOCUS: readonly string[] = ['focus', 'grades', 'toast', 'safe']

/**
 * 场景 4 · 微缩作业与成绩
 * 左：焦点优先作业卡（倒计时轻微呼吸脉动）+ 语义状态行（钴蓝实心点「未提交」/ 琥珀时钟
 * 「待审核」）+ 底部绿色安全确认条（phase 3 描边点亮）；右上：官方成绩单，phase 1 自动
 * 触发（或点眼睛按钮手动切换）玻璃扫光幕布 + blur(7px) 柔和磨砂遮罩；右下：Windows 11
 * 原生磨砂通知卡，phase 2 从右下角以弹簧曲线滑入浮起（独立槽位，绝不遮挡正文）。
 */
export function HomeworkShieldScene({ phase, onInteract }: HomeworkShieldSceneProps): JSX.Element {
  const [maskManual, setMaskManual] = useState<boolean | null>(null)
  const [toastManual, setToastManual] = useState<boolean | null>(null)
  const [sweepKey, setSweepKey] = useState(0)

  useEffect(() => {
    setMaskManual(null)
    setToastManual(null)
  }, [phase])

  const masked = maskManual ?? phase >= 1
  const toastOn = toastManual ?? phase >= 2
  const focus = FOCUS[phase] ?? 'focus'
  const blk = (name: string): string => (name === focus ? 'qs-blk is-focus' : 'qs-blk is-dim')
  const maskCls = masked ? 'qs-mask is-masked' : 'qs-mask'

  const toggleMask = (): void => {
    onInteract()
    setMaskManual(!masked)
    setSweepKey((value) => value + 1)
  }

  return (
    <div className="qs-mini qs-scene-homework" data-phase={phase}>
      <div className="qs-hw">
        <section
          className={`${blk('focus')} qs-card qs-col qs-pane qs-hw-focus`}
          data-qs-demo={phase === 0 ? 'current' : undefined}
        >
          <div className="qs-row qs-ddl">
            <span className="qs-ddl-badge" aria-hidden="true">
              <Clock3 size={15} />
            </span>
            <span className="qs-col qs-ddl-copy">
              <span className="qs-muted">下一步优先 · 数据结构与算法</span>
              <strong>实验三最短路径</strong>
            </span>
            <span className="qs-row qs-ddl-when">
              <b className="qs-ddl-left">剩 6 小时</b>
              <em>12月17日 23:59</em>
            </span>
          </div>

          <div className="qs-col qs-task-rows">
            <span className="qs-task-row">
              <i className="qs-dot" aria-hidden="true" />
              <span>德法作业4</span>
              <em className="qs-auto">未提交</em>
            </span>
            <span className="qs-task-row">
              <Clock3 size={12} className="qs-clock" aria-hidden="true" />
              <span>程序设计基础 · 平时作业</span>
              <em className="qs-auto">待审核</em>
            </span>
          </div>

          <p
            className={`${blk('safe')} qs-safe`}
            data-qs-demo={phase === 3 ? 'current' : undefined}
          >
            <ShieldCheck size={13} aria-hidden="true" />
            草稿暂存官方页 · 最终人工确认提交
          </p>
        </section>

        <section className={`${blk('grades')} qs-card qs-col qs-pane qs-hw-grades`}>
          <i key={sweepKey} className="qs-sweep" aria-hidden="true" />
          <div className="qs-row">
            <span className="qs-muted">教务官方成绩单</span>
            <button
              type="button"
              aria-pressed={masked}
              data-qs-demo={phase === 1 ? 'current' : undefined}
              className="qs-btn qs-auto"
              onClick={toggleMask}
            >
              {masked ? (
                <>
                  <EyeOff size={12} aria-hidden="true" />
                  已遮罩
                </>
              ) : (
                <>
                  <Eye size={12} aria-hidden="true" />
                  隐私遮罩
                </>
              )}
            </button>
          </div>
          <div className="qs-row qs-gpa">
            <span>加权 GPA</span>
            <b className={maskCls}>4.20</b>
            <span className="qs-gpa-scale" aria-hidden="true">
              <i style={{ width: '84%' }} />
            </span>
          </div>
          <div className="qs-scores">
            {SCORES.map((row) => (
              <span key={row.course}>
                <em>{row.course}</em>
                <b className={maskCls}>{row.score}</b>
              </span>
            ))}
          </div>
        </section>

        <div
          className={`${blk('toast')} qs-toast-slot`}
          data-qs-demo={phase === 2 ? 'current' : undefined}
        >
          <div className={toastOn ? 'qs-card qs-col qs-toast is-on' : 'qs-card qs-col qs-toast'}>
            <span className="qs-row qs-toast-head">
              <BrandMark size={14} />
              StudyNext
              <em className="qs-auto">刚刚</em>
            </span>
            <strong className="qs-inline">
              <BellRing size={11} aria-hidden="true" />
              离屏 DDL 提醒
            </strong>
            <span>《数据结构实验三》3 小时后截止</span>
          </div>
        </div>
      </div>
    </div>
  )
}
