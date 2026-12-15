import { useMemo, useState, type JSX } from 'react'
import { Eye, EyeOff, GraduationCap } from 'lucide-react'
import type { JwxtGrade, JwxtSnapshot } from '@shared/types'
import { computeJwxtGpaSummary } from '@shared/jwxt-url'
import { jwxtSemesterKey } from '@shared/jwxt-semester'

export interface JwxtGradesSectionProps {
  jwxt?: JwxtSnapshot | undefined
  hideGrades: boolean
  onToggleHideGrades: (hidden: boolean) => void
}

type GradeStatus = 'passed' | 'failed' | 'retake' | 'pending'

const STATUS_LABEL: Record<GradeStatus, string> = {
  passed: '通过',
  failed: '未通过',
  retake: '补考',
  pending: '待确认'
}

const STATUS_TONE: Record<GradeStatus, string> = {
  passed: 'is-passed',
  failed: 'is-failed',
  retake: 'is-retake',
  pending: 'is-pending'
}

function gradeStatus(grade: JwxtGrade): GradeStatus {
  if (grade.retake) return 'retake'
  if (grade.passed === true) return 'passed'
  if (grade.passed === false) return 'failed'
  const score = grade.numericScore
  if (score !== null && Number.isFinite(score)) return score >= 60 ? 'passed' : 'failed'
  return 'pending'
}

function formatGpa(value: number | null): string {
  return value !== null && Number.isFinite(value) ? value.toFixed(2) : '—'
}

/**
 * 教务官方成绩单（只读 · 离线缓存）。
 *
 * 零噪契约：`jwxt.grades.length === 0` 时直接返回 `null`，未接入教务系统的工作区
 * 不会在「作业记录」页留下任何额外元素。
 */
export function JwxtGradesSection({
  jwxt,
  hideGrades,
  onToggleHideGrades
}: JwxtGradesSectionProps): JSX.Element | null {
  const [semesterFilter, setSemesterFilter] = useState('all')

  const grades = useMemo(() => jwxt?.grades ?? [], [jwxt?.grades])

  const summary = useMemo(() => computeJwxtGpaSummary(grades), [grades])

  const semesters = useMemo(() => {
    const unique = new Set<string>()
    for (const grade of grades) unique.add(grade.semester)
    return [...unique].sort(
      (a, b) => jwxtSemesterKey(b).localeCompare(jwxtSemesterKey(a)) || b.localeCompare(a)
    )
  }, [grades])

  const rows = useMemo(() => {
    const filtered =
      semesterFilter === 'all'
        ? grades
        : grades.filter((grade) => grade.semester === semesterFilter)
    return [...filtered].sort(
      (a, b) =>
        jwxtSemesterKey(b.semester).localeCompare(jwxtSemesterKey(a.semester)) ||
        a.courseName.localeCompare(b.courseName, 'zh-CN')
    )
  }, [grades, semesterFilter])

  if (grades.length === 0) return null

  // 绩点制：国内高校常见 4.0 与 5.0 两种；任一学期超过 4 即按 5.0 制归一化条形。
  const gpaScale = summary.bySemester.some((item) => (item.weightedGpa ?? 0) > 4) ? 5 : 4

  return (
    <section
      className="jwxt-grades-card"
      data-testid="jwxt-grades-section"
      data-grades-hidden={hideGrades ? 'true' : 'false'}
      aria-label="教务官方成绩单"
    >
      <header className="jwxt-grades-head">
        <div className="jwxt-grades-head-main">
          <span className="jwxt-grades-icon" aria-hidden="true">
            <GraduationCap size={15} />
          </span>
          <div>
            <h2 className="jwxt-grades-title">教务官方成绩单</h2>
            <p className="jwxt-grades-sub">共 {grades.length} 门成绩 · 离线缓存</p>
          </div>
        </div>
        <button
          type="button"
          className="jwxt-privacy-toggle"
          data-testid="jwxt-hide-grades-toggle"
          aria-pressed={hideGrades}
          onClick={() => onToggleHideGrades(!hideGrades)}
        >
          {hideGrades ? (
            <Eye size={14} aria-hidden="true" />
          ) : (
            <EyeOff size={14} aria-hidden="true" />
          )}
          <span>{hideGrades ? '显示分数' : '隐藏分数'}</span>
        </button>
      </header>

      <div className="jwxt-gpa-kpis">
        <div className="jwxt-gpa-kpi">
          <span className="jwxt-gpa-kpi-label">加权平均绩点</span>
          <strong className="jwxt-gpa-kpi-value jwxt-sensitive-value">
            {formatGpa(summary.weightedGpa)}
          </strong>
        </div>
        <div className="jwxt-gpa-kpi">
          <span className="jwxt-gpa-kpi-label">已获学分</span>
          <strong className="jwxt-gpa-kpi-value jwxt-sensitive-value">
            {summary.earnedCredits.toFixed(1)}
          </strong>
        </div>
        <div className="jwxt-gpa-kpi">
          <span className="jwxt-gpa-kpi-label">通过课程</span>
          <strong className="jwxt-gpa-kpi-value jwxt-sensitive-value">
            {summary.passedCount} 门
          </strong>
        </div>
        {summary.retakeCount > 0 ? (
          <div className="jwxt-gpa-kpi is-warning">
            <span className="jwxt-gpa-kpi-label">补考 / 重修</span>
            <strong className="jwxt-gpa-kpi-value jwxt-sensitive-value">
              {summary.retakeCount} 门
            </strong>
          </div>
        ) : null}
      </div>

      {summary.bySemester.length > 0 ? (
        <div className="jwxt-gpa-bars" aria-label="各学期绩点趋势">
          {summary.bySemester.map((item) => {
            const ratio =
              item.weightedGpa !== null
                ? Math.min(1, Math.max(0.04, item.weightedGpa / gpaScale))
                : 0
            return (
              <div className="jwxt-gpa-bar-card" key={item.semester}>
                <span className="jwxt-gpa-bar-semester">{item.semester}</span>
                <span className="jwxt-gpa-bar-track" aria-hidden="true">
                  <span className="jwxt-gpa-bar-fill" style={{ width: `${ratio * 100}%` }} />
                </span>
                <span className="jwxt-gpa-bar-value jwxt-sensitive-value">
                  {formatGpa(item.weightedGpa)}
                </span>
                <span className="jwxt-gpa-bar-credits jwxt-sensitive-value">
                  {item.earnedCredits.toFixed(1)} 学分
                </span>
              </div>
            )
          })}
        </div>
      ) : null}

      <div className="jwxt-semester-pills" role="group" aria-label="按学期筛选成绩">
        <button
          type="button"
          className={semesterFilter === 'all' ? 'jwxt-semester-pill active' : 'jwxt-semester-pill'}
          aria-pressed={semesterFilter === 'all'}
          onClick={() => setSemesterFilter('all')}
        >
          全部学期
        </button>
        {semesters.map((semester) => (
          <button
            key={semester}
            type="button"
            className={
              semesterFilter === semester ? 'jwxt-semester-pill active' : 'jwxt-semester-pill'
            }
            aria-pressed={semesterFilter === semester}
            onClick={() => setSemesterFilter(semester)}
          >
            {semester}
          </button>
        ))}
      </div>

      <div className="jwxt-grades-scroll">
        <table className="jwxt-grades-table">
          <thead>
            <tr>
              <th scope="col">课程名称</th>
              <th scope="col">学期</th>
              <th scope="col">学分</th>
              <th scope="col">成绩</th>
              <th scope="col">绩点</th>
              <th scope="col">状态</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((grade) => {
              const status = gradeStatus(grade)
              return (
                <tr key={grade.id}>
                  <th scope="row" className="jwxt-grade-course">
                    <span className="jwxt-grade-name">{grade.courseName}</span>
                    {grade.teacher || grade.courseNature ? (
                      <span className="jwxt-grade-sub">
                        {[grade.teacher, grade.courseNature].filter(Boolean).join(' · ')}
                      </span>
                    ) : null}
                  </th>
                  <td>{grade.semester}</td>
                  <td className="jwxt-sensitive-value">
                    {grade.credit !== null ? grade.credit.toFixed(1) : '—'}
                  </td>
                  <td className="jwxt-sensitive-value">{grade.score || '—'}</td>
                  <td className="jwxt-sensitive-value">{formatGpa(grade.gpa)}</td>
                  <td>
                    <span className={`jwxt-grade-status ${STATUS_TONE[status]}`}>
                      {STATUS_LABEL[status]}
                    </span>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
