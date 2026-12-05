import { decodeEntities, matchFirst, normalizeText } from './common'

export interface LoginProbe {
  state: 'authenticated' | 'logged_out' | 'unknown'
  reason: string
}

const LOGIN_URL_MARKERS = [
  'passport2.chaoxing.com/login',
  'passport.chaoxing.com/login',
  'passport2.chaoxing.com/fanyalogin'
]

const LOGIN_BODY_MARKERS = ['id="loginBtn"', 'id="phone"', 'name="pwd"', '用户登录', '新用户注册']

const AUTH_BODY_MARKERS = ['个人空间', 'id="frame_content"', 'aria-label="账号', 'var uid']

export function detectLoginState(finalUrl: string, body: string): LoginProbe {
  const url = finalUrl.toLowerCase()
  const hasLoginUrl = LOGIN_URL_MARKERS.some((marker) => url.includes(marker))
  const hasAuthMarker = AUTH_BODY_MARKERS.some((marker) => body.includes(marker))
  if (hasLoginUrl && !hasAuthMarker) {
    return { state: 'logged_out', reason: '请求被重定向到学习通登录页' }
  }
  if (hasAuthMarker) {
    return { state: 'authenticated', reason: '页面包含个人空间标识' }
  }
  const loginHits = LOGIN_BODY_MARKERS.filter((marker) => body.includes(marker)).length
  if (loginHits >= 2 || hasLoginUrl) {
    return { state: 'logged_out', reason: '页面呈现登录表单' }
  }
  return { state: 'unknown', reason: '页面结构无法判定登录状态' }
}

export type SecurityChallengeKind =
  | 'none'
  | 'login_required'
  | 'slider_captcha'
  | 'sms_verification'
  | 'password_reset'
  | 'unknown_captcha'

export interface SecurityChallengeProbe {
  /** 是否出现需要用户本人在官方页面处理的安全验证/密码流程。 */
  challenged: boolean
  kind: SecurityChallengeKind
  /** 面向用户的中文状态描述。 */
  message: string
  /** 建议用户在官方 Portal 手动完成的动作；正常页面为空字符串。 */
  guidance: string
}

const SLIDER_CHALLENGE_RE =
  /滑动验证|滑块验证|拖动滑块|请完成验证|slide\s*-?\s*verify|nc_1_n1z|nc-container|geetest|verify-slide|antispiderShowVerify/i
const SMS_CHALLENGE_RE =
  /二次验证|二次校验|身份验证|请输入短信验证码|获取短信验证码|获取手机验证码|请输入手机验证码|短信动态码|安全校验|sms\s*-?\s*code|mobilecode/i
const PASSWORD_RESET_RE = /重置密码|设置新密码|确认新密码|找回密码|密码找回|修改密码/
const PASSWORD_RESET_FIELD_RE = /新密码|确认密码|password\s*reset|reset\s*password/i
const GENERIC_CAPTCHA_RE = /验证码|captcha|antispider|安全验证/i
const PASSWORD_RESET_URL_RE =
  /findpassword|find-password|resetpassword|reset-password|forgetpassword|forget-password|retrievepassword|password\/reset|密码找回/i

/**
 * 只读识别学习通返回的安全验证/密码流程页面（正常登录、滑块验证、二次短信验证、找回密码）。
 *
 * 这里只做页面特征判定，绝不包含任何验证码识别、绕过或代填逻辑；
 * 命中后统一提示用户回到官方 Portal 手动完成操作。
 */
export function detectSecurityChallenge(finalUrl: string, body: string): SecurityChallengeProbe {
  const url = finalUrl.toLowerCase()
  const passwordResetByUrl = PASSWORD_RESET_URL_RE.test(url)
  const passwordResetByBody = PASSWORD_RESET_RE.test(body) && PASSWORD_RESET_FIELD_RE.test(body)
  if (passwordResetByUrl || passwordResetByBody) {
    return {
      challenged: true,
      kind: 'password_reset',
      message: '学习通返回了密码找回/重置流程页面',
      guidance: '请在官方 Portal 中按官方流程手动完成密码重置，再重新登录学习通。'
    }
  }

  if (SLIDER_CHALLENGE_RE.test(body) || SLIDER_CHALLENGE_RE.test(url)) {
    return {
      challenged: true,
      kind: 'slider_captcha',
      message: '学习通要求完成滑动验证码',
      guidance: '请在官方 Portal 中手动完成滑动验证，完成后回到 StudyNext 重试。'
    }
  }

  if (SMS_CHALLENGE_RE.test(body)) {
    return {
      challenged: true,
      kind: 'sms_verification',
      message: '学习通要求完成二次短信/身份验证',
      guidance: '请在官方 Portal 中手动完成短信验证；StudyNext 不会读取、转发或代填任何验证码。'
    }
  }

  if (detectLoginState(finalUrl, body).state === 'logged_out') {
    return {
      challenged: false,
      kind: 'login_required',
      message: '尚未登录学习通或登录态已失效',
      guidance: '请在官方 Portal 中手动登录学习通后重试同步。'
    }
  }

  if (GENERIC_CAPTCHA_RE.test(body) || GENERIC_CAPTCHA_RE.test(url)) {
    return {
      challenged: true,
      kind: 'unknown_captcha',
      message: '学习通返回了安全验证或访问受限页面',
      guidance: '请在官方 Portal 中手动完成页面验证，再回到 StudyNext 重试。'
    }
  }

  return { challenged: false, kind: 'none', message: '', guidance: '' }
}

export interface ChaoxingProfile {
  name: string | null
  school: string | null
  uid: string | null
  fid: string | null
}

/**
 * The personal-space shell keeps the course grid in a cross-origin iframe
 * (`#frame_content`). Fetch that frame URL with the same session before
 * parsing course links.
 */
export function parseCourseFrameUrl(
  html: string,
  baseUrl = 'https://i.chaoxing.com/base'
): string | null {
  const tags = html.match(/<iframe\b[^>]*>/gi) ?? []
  for (const tag of tags) {
    const id = matchFirst(tag, /\bid\s*=\s*["']?([^"'\s>]+)/i)
    const name = matchFirst(tag, /\bname\s*=\s*["']?([^"'\s>]+)/i)
    if (id !== 'frame_content' && name !== 'frame_content') continue
    const src =
      matchFirst(tag, /\bsrc\s*=\s*["']([^"']+)["']/i) ?? matchFirst(tag, /\bsrc\s*=\s*([^\s>]+)/i)
    if (!src) continue
    const raw = decodeEntities(src)
      .trim()
      .replace(/^["']+|["']+$/g, '')
    if (!raw || raw === 'about:blank' || raw.startsWith('javascript:')) continue
    try {
      const url = new URL(raw, baseUrl)
      if (url.protocol !== 'https:') continue
      if (url.toString() === new URL(baseUrl).toString()) continue
      return url.toString()
    } catch {
      continue
    }
  }

  // The personal-space shell often renders iframe src via JS; the same URL is
  // present in the module menu as dataurl / setUrl(...) before scripts run.
  const dataUrl = matchFirst(
    html,
    /dataurl\s*=\s*["'](https:\/\/mooc2-ans\.chaoxing\.com\/visit\/interaction[^"']*)["']/i
  )
  if (dataUrl) return decodeEntities(dataUrl)
  const setUrlTarget = matchFirst(
    html,
    /setUrl\([^,]*,\s*['"](https:\/\/mooc2-ans\.chaoxing\.com\/visit\/interaction[^'"]*)['"]/i
  )
  if (setUrlTarget) return decodeEntities(setUrlTarget)
  return null
}

export function parseProfile(html: string): ChaoxingProfile {
  const name =
    matchFirst(html, /aria-label="账号[:：]\s*([^"<]{1,40})"/) ??
    matchFirst(html, /账号[:：]\s*([^<\s"']{1,40})/)
  const school = matchFirst(html, /id="siteName"[^>]*title="([^"]+)"/)
  const rawUid = matchFirst(html, /var uid\s*=\s*'?(\d+)'?/)
  // Only a numeric platform UID is stable identity; never derive it from a display name.
  const uid = rawUid && /^\d{1,20}$/.test(rawUid) ? rawUid : null
  const fid = matchFirst(html, /"fid"\s*:\s*"?(\d+)"?/) ?? matchFirst(html, /var fid\s*=\s*'(\d+)'/)
  return {
    name: normalizeText(name),
    school: normalizeText(school),
    uid: normalizeText(uid),
    fid: normalizeText(fid)
  }
}
