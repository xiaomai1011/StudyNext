import type { JSX } from 'react'
import { Keyboard } from 'lucide-react'
import { Modal } from './Modal'

interface ShortcutEntry {
  keys: readonly string[]
  label: string
  hint?: string
}

interface ShortcutGroup {
  title: string
  items: readonly ShortcutEntry[]
}

const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  {
    title: '全局导航',
    items: [
      { keys: ['Ctrl', 'K'], label: '打开全局搜索与命令面板' },
      { keys: ['Ctrl', '1'], label: '切换到「今天」工作台' },
      { keys: ['Ctrl', '2'], label: '切换到「课程」空间' },
      { keys: ['Ctrl', '3'], label: '切换到「作业」工作台' },
      { keys: ['?'], label: '打开快捷键速查' }
    ]
  },
  {
    title: '任务与笔记',
    items: [
      { keys: ['Ctrl', 'N'], label: '新建本地任务' },
      { keys: ['Ctrl', 'S'], label: '立即保存当前课程笔记' },
      { keys: ['Ctrl', 'B'], label: '笔记编辑器加粗选中文本' },
      { keys: ['Ctrl', 'Enter'], label: '在命令面板执行快捷次要操作' }
    ]
  },
  {
    title: '界面与阅读',
    items: [
      { keys: ['Ctrl', '+'], label: '放大界面（也可用 Ctrl+=、Ctrl+Shift+= 或 Ctrl+数字键盘 +）' },
      { keys: ['Ctrl', '-'], label: '缩小界面缩放比例' },
      { keys: ['Ctrl', '0'], label: '重置界面缩放到 100%' },
      { keys: ['Esc'], label: '关闭当前弹窗、菜单或退出专注写作' }
    ]
  }
]

interface ShortcutsModalProps {
  onClose: () => void
}

export function ShortcutsModal({ onClose }: ShortcutsModalProps): JSX.Element {
  return (
    <Modal title="快捷键速查" onClose={onClose} wide>
      <div className="shortcuts-modal-body">
        <p className="shortcuts-modal-intro">
          <Keyboard size={14} aria-hidden="true" />
          <span>在非输入状态下可直接按键触发，macOS 可用 ⌘ 替代 Ctrl。</span>
        </p>
        <div className="shortcuts-grid">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} className="shortcuts-group">
              <h3 className="shortcuts-group-title">{group.title}</h3>
              <ul className="shortcuts-list">
                {group.items.map((item) => (
                  <li key={item.label} className="shortcuts-row">
                    <span className="shortcuts-label">{item.label}</span>
                    <span className="shortcuts-keys">
                      {item.keys.map((key, index) => (
                        <span key={`${key}-${index}`} className="shortcuts-key-wrap">
                          {index > 0 ? <span className="shortcuts-plus">+</span> : null}
                          <kbd className="shortcuts-kbd">{key}</kbd>
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </Modal>
  )
}
