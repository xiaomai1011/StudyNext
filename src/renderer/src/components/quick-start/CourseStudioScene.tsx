import { useEffect, useState, type CSSProperties, type JSX } from 'react'
import { FileText, LayoutGrid, ListChecks, PanelLeftClose } from 'lucide-react'

export interface CourseStudioSceneProps {
  phase: number
  onInteract: () => void
}

type ViewKey = 'gallery' | 'space'

interface GalleryCard {
  name: string
  initial: string
  meta: string
  pending: number
  progress: number
  tone: string
}

const GALLERY: readonly GalleryCard[] = [
  {
    name: '数据结构与算法',
    initial: '数',
    meta: '学习通 · 3 章 · 2 作业',
    pending: 2,
    progress: 62,
    tone: '#4278f2'
  },
  {
    name: '高等数学Ⅰ',
    initial: '高',
    meta: '教务 · 平时分 94.2',
    pending: 0,
    progress: 88,
    tone: '#7d7cf0'
  },
  {
    name: '程序设计基础',
    initial: '程',
    meta: '学习通 · 课件 12 份',
    pending: 1,
    progress: 45,
    tone: '#e9a15c'
  },
  {
    name: '大学英语（读写）',
    initial: '英',
    meta: 'U校园 · 单元 6 / 8',
    pending: 1,
    progress: 75,
    tone: '#2fa37c'
  }
]

const RAIL: readonly { title: string; items: readonly string[] }[] = [
  { title: '待处理', items: ['数据结构与算法', '高等数学Ⅰ'] },
  { title: '学习通', items: ['程序设计基础', '专业导论'] },
  { title: 'U校园', items: ['大学英语（读写）'] }
]

const TODOS: readonly string[] = ['整理泰勒公式推导', '复盘教师批语错题', '默写拉格朗日余项证明']

const FOCUS: readonly string[] = ['gallery', 'gallery', 'notes', 'grades']

/**
 * 场景 3 · 微缩课程空间
 * 顶部：真实的「收起侧栏 / 全部课程」切换胶囊；画廊态呈现 2×2 瓷白课程卡（学科色顶带 +
 * 字母圆标 + 贴底动态填充进度线 + 悬停柔和浮起），点击任意课程卡丝滑切入单课空间；
 * 单课空间态呈现分组侧栏 + 可勾选的 `考前复习清单.md`（弹簧勾选 + 自动保存绿点脉冲）+
 * 带扫描式荧光高亮条的 `讲义重点.pdf` 预览卡 + 随勾选联动跳动的学情学分条。
 */
export function CourseStudioScene({ phase, onInteract }: CourseStudioSceneProps): JSX.Element {
  const [viewManual, setViewManual] = useState<ViewKey | null>(null)
  const [todos, setTodos] = useState<boolean[]>([true, false, false])

  useEffect(() => {
    setViewManual(null)
    setTodos(
      phase >= 3 ? [true, true, true] : phase >= 2 ? [true, true, false] : [true, false, false]
    )
  }, [phase])

  const view: ViewKey = viewManual ?? (phase >= 2 ? 'space' : 'gallery')
  const focus = FOCUS[phase] ?? 'gallery'
  const blk = (name: string): string => (name === focus ? 'qs-blk is-focus' : 'qs-blk is-dim')
  const checked = todos.filter(Boolean).length

  const pickView = (next: ViewKey): void => {
    onInteract()
    setViewManual(next)
  }

  const toggleTodo = (index: number): void => {
    onInteract()
    setTodos((current) => current.map((done, position) => (position === index ? !done : done)))
  }

  return (
    <div className="qs-mini qs-col qs-scene-courses" data-phase={phase}>
      <div className="qs-row">
        <div className="qs-seg">
          <button
            type="button"
            aria-pressed={view === 'space'}
            data-qs-demo={phase === 1 ? 'current' : undefined}
            className={view === 'space' ? 'is-on' : undefined}
            onClick={() => pickView('space')}
          >
            <PanelLeftClose size={12} aria-hidden="true" />
            收起侧栏
          </button>
          <button
            type="button"
            aria-pressed={view === 'gallery'}
            className={view === 'gallery' ? 'is-on' : undefined}
            onClick={() => pickView('gallery')}
          >
            <LayoutGrid size={12} aria-hidden="true" />
            全部课程
          </button>
        </div>
        <span className="qs-muted">
          {view === 'gallery' ? '本学期课程空间 · 4 门课 · 4 项待交' : '数据结构与算法 · 第 3 章'}
        </span>
      </div>

      {view === 'gallery' ? (
        <div className={`${blk('gallery')} qs-gallery`}>
          {GALLERY.map((card, index) => (
            <button
              key={card.name}
              type="button"
              data-qs-demo={phase === 0 && index === 1 ? 'current' : undefined}
              className="qs-card qs-gcard"
              style={{ '--tone': card.tone, '--qs-i': index } as CSSProperties}
              onClick={() => pickView('space')}
            >
              <span className="qs-gcard-band" aria-hidden="true">
                <i>{card.initial}</i>
              </span>
              <strong>{card.name}</strong>
              <em>{card.meta}</em>
              <span className="qs-row qs-gcard-foot">
                <span>{card.pending > 0 ? `${card.pending} 项待交` : '已清空'}</span>
                <span>{card.progress}%</span>
              </span>
              <span className="qs-gcard-line" aria-hidden="true">
                <i style={{ width: `${card.progress}%` }} />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="qs-space">
          <aside className="qs-card qs-col qs-pane qs-course-rail">
            {RAIL.map((group) => (
              <div key={group.title} className="qs-col qs-rail-group">
                <span className="qs-muted">{group.title}</span>
                {group.items.map((item) => (
                  <span
                    key={item}
                    className={item === '数据结构与算法' ? 'qs-rail-item is-on' : 'qs-rail-item'}
                  >
                    <i className="qs-dot" aria-hidden="true" />
                    {item}
                  </span>
                ))}
              </div>
            ))}
          </aside>

          <div className="qs-col qs-space-main">
            <div className={`${blk('notes')} qs-card qs-col qs-pane qs-notes`}>
              <span className="qs-row">
                <ListChecks size={12} aria-hidden="true" />
                <strong>考前复习清单.md</strong>
                <em className="qs-muted qs-auto qs-inline">
                  <i key={checked} className="qs-save-dot" aria-hidden="true" />
                  已自动保存
                </em>
              </span>
              {TODOS.map((label, index) => (
                <label
                  key={label}
                  data-qs-demo={phase === 2 && index === 2 ? 'current' : undefined}
                  className={todos[index] ? 'qs-check is-done' : 'qs-check'}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(todos[index])}
                    onChange={() => toggleTodo(index)}
                  />
                  <i className="qs-check-box" aria-hidden="true" />
                  <span>{label}</span>
                </label>
              ))}
            </div>

            <div className="qs-card qs-col qs-pane qs-pdf">
              <span className="qs-row">
                <FileText size={12} aria-hidden="true" />
                <strong>讲义重点.pdf</strong>
                <em className="qs-muted qs-auto">2 / 24 页</em>
              </span>
              <span className="qs-col qs-pdf-page" aria-hidden="true">
                <i className="qs-pdf-scan" />
                <i style={{ width: '68%' }} />
                <i style={{ width: '92%' }} />
                <i style={{ width: '54%' }} />
                <i style={{ width: '78%' }} />
              </span>
            </div>

            <div
              className={`${blk('grades')} qs-card qs-metrics`}
              data-qs-demo={phase === 3 ? 'current' : undefined}
            >
              <span>
                平时分 <b>94.2</b>
              </span>
              <span>
                学分 <b key={checked}>{31 + checked * 2}</b> / 65
              </span>
              <span className="qs-muted qs-auto">官方学情 · 只读</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
