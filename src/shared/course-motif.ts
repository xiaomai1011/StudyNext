import type { Course } from './types'

export type CourseMotifKind =
  | 'constellation'
  | 'globe'
  | 'gaussian'
  | 'glass_layers'
  | 'lattice'
  | 'scroll'
  | 'waveform'
  | 'grid_pulse'

export const COURSE_MOTIF_ORDER: readonly CourseMotifKind[] = [
  'constellation',
  'globe',
  'gaussian',
  'glass_layers',
  'lattice',
  'scroll',
  'waveform',
  'grid_pulse'
] as const

export type CourseMotifInput = Pick<Course, 'id' | 'name'> & {
  category?: string | null | undefined
  source?: Course['source'] | undefined
}

export interface CourseMotifMatch {
  kind: CourseMotifKind
  matchedBy: 'semantic' | 'fallback'
}

function keywordPattern(...groups: string[]): RegExp {
  const alternatives = groups.flatMap((group) =>
    group.split('|').map((keyword) => {
      const literal = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // ASCII-only boundaries keep short tokens out of words like "daily",
      // while allowing titles that mix Chinese with tokens like "AI".
      return /^[a-z+]{1,3}$/.test(keyword) ? '(?<![a-z0-9])' + literal + '(?![a-z0-9])' : literal
    })
  )
  return new RegExp(alternatives.join('|'))
}

// First match wins. Semantic priority is independent of the fallback bucket order.
const SEMANTIC_RULES: readonly (readonly [CourseMotifKind, RegExp])[] = [
  [
    'globe',
    keywordPattern(
      '网络|通信|通讯|物联网|操作系统|计组|组成原理|体系结构|系统结构|嵌入式|单片机|电路|电子|信号|芯片|微机',
      '信息安全|网络安全|密码|协议|路由|分布式|地理|国际关系|国际贸易|全球',
      'network|operating system|embedded|circuit|security'
    )
  ],
  [
    'waveform',
    keywordPattern(
      '英语|外语|日语|德语|法语|韩语|俄语|西班牙语|翻译|听说|口语|读写|语音|语言学|演讲|大学英语|学术英语|雅思|托福',
      'cet|ielts|toefl|english|japanese|french|german|linguistics|unipus|u校园'
    )
  ],
  [
    'glass_layers',
    keywordPattern(
      '设计|艺术|媒体|建筑|交互|视觉|美学|摄影|动画|影视|音乐|绘画|雕塑|服装|工业设计|平面|版式|色彩|造型',
      'design|art|media|music|architecture|ui|ux'
    )
  ],
  [
    'gaussian',
    keywordPattern(
      '数学|高数|微积分|线代|线性代数|概率|统计|离散|数值|运筹|微分|几何|代数|复变|实变|泛函|拓扑|金融|会计|计量|精算|财务|投资|审计|税收',
      'math|calculus|algebra|probability|statistics|finance|accounting'
    )
  ],
  [
    'constellation',
    keywordPattern(
      '数据结构|算法|编程|程序设计|软件|人工智能|机器学习|深度学习|大模型|编译|数据库|大数据|数据挖掘|数据科学|计算机|云计算|前端|后端|图形学|图像处理|视觉计算',
      'python|java|c++|c语言|rust|golang|typescript|javascript|web|sql|linux',
      'algorithm|data structure|software|programming|machine learning|ai'
    )
  ],
  [
    'lattice',
    keywordPattern(
      '物理|化学|生物|医学|生命|基因|药学|解剖|病理|临床|护理|材料|力学|机械|土木|能源|环境|天文|光学|量子|热力|流体|电磁|化工|工程制图|自动控制|控制原理|机器人',
      'physics|chemistry|biology|medicine|quantum|mechanics|material'
    )
  ],
  [
    'scroll',
    keywordPattern(
      '历史|近代史|史纲|思政|马克思|毛概|习概|道德与法治|形式与政策|形势与政策|政治|文学|中文|语文|诗词|写作|哲学|伦理|法学|法律|宪法|民法|刑法',
      '经济|管理|市场营销|人力资源|社会学|心理学|教育|新闻|传播|文化',
      'history|literature|philosophy|law|economics|management|psychology|sociology'
    )
  ],
  [
    'grid_pulse',
    keywordPattern(
      '实验|实训|实习|课程设计|综合实践|社会实践|毕业设计|体育|健美|篮球|足球|羽毛球|乒乓球|网球|游泳|瑜伽|武术|太极|健身|军训|军事|创新|创业|劳动|职业规划|就业指导',
      'physical education|sport|lab|workshop|practice'
    )
  ]
]

function fnv1a(value: string): number {
  let hash = 2166136261
  for (let index = 0; index < value.length; index++) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 16777619) >>> 0
  }
  return hash
}

export function resolveCourseMotifMatch(course: CourseMotifInput): CourseMotifMatch {
  const subject = (course.name + ' ' + (course.category ?? ''))
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/g, ' ')

  for (const [kind, pattern] of SEMANTIC_RULES) {
    if (pattern.test(subject)) return { kind, matchedBy: 'semantic' }
  }

  if (course.source === 'unipus') return { kind: 'waveform', matchedBy: 'semantic' }

  const bucket = fnv1a(course.id || course.name || 'course') % COURSE_MOTIF_ORDER.length
  return { kind: COURSE_MOTIF_ORDER[bucket]!, matchedBy: 'fallback' }
}

export function resolveCourseMotif(course: CourseMotifInput): CourseMotifKind {
  return resolveCourseMotifMatch(course).kind
}

export function resolveCourseShelfMotifs(
  courses: readonly CourseMotifInput[]
): Record<string, CourseMotifKind> {
  const used = new Set<CourseMotifKind>()
  const matches = courses.map((course) => {
    const match = resolveCourseMotifMatch(course)
    if (match.matchedBy === 'semantic') used.add(match.kind)
    return { id: course.id, ...match }
  })

  return Object.fromEntries(
    matches.map(({ id, kind, matchedBy }) => {
      if (matchedBy === 'fallback' && used.has(kind) && used.size < COURSE_MOTIF_ORDER.length) {
        const start = COURSE_MOTIF_ORDER.indexOf(kind)
        for (let offset = 1; offset < COURSE_MOTIF_ORDER.length; offset++) {
          const candidate = COURSE_MOTIF_ORDER[(start + offset) % COURSE_MOTIF_ORDER.length]!
          if (!used.has(candidate)) {
            kind = candidate
            break
          }
        }
      }
      used.add(kind)
      return [id, kind] as const
    })
  )
}
