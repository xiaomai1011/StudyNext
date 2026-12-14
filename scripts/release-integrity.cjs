const { createHash } = require('node:crypto')
const { closeSync, existsSync, openSync, readFileSync, readSync, statSync } = require('node:fs')
const { join } = require('node:path')
const { gunzipSync } = require('node:zlib')
const { blake2b } = require('@noble/hashes/blake2.js')

const MANIFEST_NAME = 'release-manifest.json'
const READ_CHUNK_SIZE = 1024 * 1024
const EXTRA_RESOURCES = {
  mcpBundle: { file: 'resources/mcp/studynext-mcp.cjs', label: 'mcp bundle' },
  reminderCompanion: {
    file: 'resources/companion/studynext-reminder.exe',
    label: 'reminder companion'
  }
}

function releasePaths(releaseDir, version) {
  const unpackedDir = join(releaseDir, 'win-unpacked')
  return {
    installer: join(releaseDir, `StudyNext-Setup-${version}.exe`),
    blockmap: join(releaseDir, `StudyNext-Setup-${version}.exe.blockmap`),
    unpackedExe: join(unpackedDir, 'StudyNext.exe'),
    appAsar: join(unpackedDir, 'resources', 'app.asar'),
    mcpBundle: join(unpackedDir, EXTRA_RESOURCES.mcpBundle.file),
    reminderCompanion: join(unpackedDir, EXTRA_RESOURCES.reminderCompanion.file)
  }
}

function sha256File(path) {
  const buffer = Buffer.alloc(READ_CHUNK_SIZE)
  const hash = createHash('sha256')
  const fd = openSync(path, 'r')
  try {
    let length
    while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, length))
    }
    return hash.digest('hex').toUpperCase()
  } finally {
    closeSync(fd)
  }
}

function fileInfo(path) {
  const stat = statSync(path, { throwIfNoEntry: false })
  if (!stat?.isFile()) return null
  return {
    path,
    size: stat.size,
    sha256: sha256File(path)
  }
}

function isMz(path) {
  if (!existsSync(path)) return false
  const header = Buffer.alloc(2)
  const fd = openSync(path, 'r')
  try {
    return (
      readSync(fd, header, 0, header.length, 0) === 2 && header[0] === 0x4d && header[1] === 0x5a
    )
  } finally {
    closeSync(fd)
  }
}

function inspectBlockmap(installerPath, blockmapPath) {
  if (!existsSync(installerPath)) return { ok: false, detail: `缺少安装包：${installerPath}` }
  if (!existsSync(blockmapPath)) return { ok: false, detail: `缺少 blockmap：${blockmapPath}` }

  let payload
  try {
    payload = JSON.parse(gunzipSync(readFileSync(blockmapPath)).toString('utf8'))
  } catch (error) {
    return { ok: false, detail: `blockmap 无法解压/解析：${error.message}` }
  }

  if (
    !payload ||
    payload.version !== '2' ||
    !Array.isArray(payload.files) ||
    payload.files.length !== 1
  ) {
    return { ok: false, detail: 'blockmap 必须是 version=2 且仅包含一个文件' }
  }
  const file = payload.files[0]
  if (!file || file.name !== 'file' || file.offset !== 0) {
    return { ok: false, detail: 'blockmap 文件项必须是 name=file、offset=0' }
  }
  if (!Array.isArray(file.sizes) || !Array.isArray(file.checksums) || file.sizes.length === 0) {
    return { ok: false, detail: 'blockmap 缺少 sizes/checksums' }
  }
  if (file.sizes.length !== file.checksums.length) {
    return { ok: false, detail: 'blockmap 的 sizes/checksums 数量不一致' }
  }

  const installerSize = statSync(installerPath).size
  let buffer = Buffer.alloc(0)
  let offset = 0
  let minBlock = Number.POSITIVE_INFINITY
  let maxBlock = 0
  const fd = openSync(installerPath, 'r')
  try {
    for (let index = 0; index < file.sizes.length; index += 1) {
      const size = file.sizes[index]
      const checksum = file.checksums[index]
      if (!Number.isSafeInteger(size) || size <= 0) {
        return { ok: false, detail: `block ${index} 的 size 不是正整数` }
      }
      if (typeof checksum !== 'string' || checksum.length !== 24) {
        return { ok: false, detail: `block ${index} 的 checksum 不是 24 字符串` }
      }
      if (size > installerSize - offset) {
        return { ok: false, detail: `block ${index} 超出安装包范围` }
      }
      const capacity = Math.min(size, READ_CHUNK_SIZE)
      if (buffer.length < capacity) buffer = Buffer.alloc(capacity)
      const hash = blake2b.create({ dkLen: 18 })
      let remaining = size
      while (remaining > 0) {
        const length = readSync(fd, buffer, 0, Math.min(remaining, buffer.length), null)
        if (length === 0) return { ok: false, detail: `block ${index} 超出安装包范围` }
        hash.update(buffer.subarray(0, length))
        remaining -= length
      }
      const actual = Buffer.from(hash.digest()).toString('base64')
      if (actual !== checksum) {
        return { ok: false, detail: `block ${index} 校验和不匹配` }
      }
      minBlock = Math.min(minBlock, size)
      maxBlock = Math.max(maxBlock, size)
      offset += size
    }
  } finally {
    closeSync(fd)
  }
  if (offset !== installerSize) {
    return { ok: false, detail: `blockmap 覆盖 ${offset} 字节，安装包为 ${installerSize} 字节` }
  }
  return {
    ok: true,
    detail: `blocks=${file.sizes.length} bytes=${offset} min=${minBlock} max=${maxBlock}`
  }
}

function createReleaseManifest(releaseDir, version, now = new Date()) {
  const paths = releasePaths(releaseDir, version)
  const installer = fileInfo(paths.installer)
  const blockmap = fileInfo(paths.blockmap)
  if (!installer) throw new Error(`缺少安装包：${paths.installer}`)
  if (!blockmap) throw new Error(`缺少 blockmap：${paths.blockmap}`)
  const coverage = inspectBlockmap(paths.installer, paths.blockmap)
  if (!coverage.ok) throw new Error(`blockmap 校验失败，拒绝生成清单：${coverage.detail}`)

  const extraResources = {}
  for (const [key, { file }] of Object.entries(EXTRA_RESOURCES)) {
    const info = fileInfo(paths[key])
    if (info) extraResources[key] = { file, size: info.size, sha256: info.sha256 }
  }
  return {
    schemaVersion: 1,
    version,
    generatedAt: now.toISOString(),
    installer: {
      file: `StudyNext-Setup-${version}.exe`,
      size: installer.size,
      sha256: installer.sha256
    },
    blockmap: {
      file: `StudyNext-Setup-${version}.exe.blockmap`,
      size: blockmap.size,
      sha256: blockmap.sha256
    },
    ...(extraResources.mcpBundle && extraResources.reminderCompanion && { extraResources })
  }
}

function validateManifestItem(errors, item, key, expectedFile) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    errors.push(`manifest.${key} 缺失或格式不是对象`)
    return
  }
  if (item.file !== expectedFile) errors.push(`manifest.${key}.file 必须是 ${expectedFile}`)
  if (!Number.isSafeInteger(item.size) || item.size <= 0) {
    errors.push(`manifest.${key}.size 必须是正整数`)
  }
  if (typeof item.sha256 !== 'string' || !/^[0-9A-F]{64}$/.test(item.sha256)) {
    errors.push(`manifest.${key}.sha256 必须是 64 位十六进制大写字符串`)
  }
}

function validateManifest(manifest, version) {
  const errors = []
  if (!manifest || typeof manifest !== 'object') {
    return ['缺少 release-manifest.json 或格式不是对象']
  }
  if (manifest.schemaVersion !== 1) errors.push('manifest.schemaVersion 必须为 1')
  if (manifest.version !== version) errors.push(`manifest.version 必须是 ${version}`)
  if (typeof manifest.generatedAt !== 'string' || Number.isNaN(Date.parse(manifest.generatedAt))) {
    errors.push('manifest.generatedAt 必须是有效 ISO 时间')
  }
  validateManifestItem(errors, manifest.installer, 'installer', `StudyNext-Setup-${version}.exe`)
  validateManifestItem(
    errors,
    manifest.blockmap,
    'blockmap',
    `StudyNext-Setup-${version}.exe.blockmap`
  )
  if (Object.hasOwn(manifest, 'extraResources')) {
    const resources = manifest.extraResources
    if (!resources || typeof resources !== 'object' || Array.isArray(resources)) {
      errors.push('manifest.extraResources 必须是对象')
    } else {
      for (const [key, { file }] of Object.entries(EXTRA_RESOURCES)) {
        validateManifestItem(errors, resources[key], `extraResources.${key}`, file)
      }
    }
  }
  return errors
}

function verifyReleaseArtifacts({ releaseDir, version, manifest, requireManifest = true }) {
  const checks = []
  const manifestErrors = validateManifest(manifest, version)
  if (!manifest) {
    if (requireManifest) {
      checks.push({
        label: 'release manifest exists',
        ok: false,
        detail: join(releaseDir, MANIFEST_NAME)
      })
    }
  } else {
    checks.push({
      label: 'release manifest is valid',
      ok: manifestErrors.length === 0,
      detail: manifestErrors.join('；') || join(releaseDir, MANIFEST_NAME)
    })
  }

  const paths = releasePaths(releaseDir, version)
  const installer = fileInfo(paths.installer)
  const blockmap = fileInfo(paths.blockmap)
  const unpackedExe = fileInfo(paths.unpackedExe)
  const appAsar = fileInfo(paths.appAsar)
  const extraResources = {
    mcpBundle: fileInfo(paths.mcpBundle),
    reminderCompanion: fileInfo(paths.reminderCompanion)
  }

  checks.push({
    label: 'installer exists',
    ok: Boolean(installer),
    detail: paths.installer
  })
  checks.push({
    label: 'installer has MZ header',
    ok: isMz(paths.installer),
    detail: paths.installer
  })
  checks.push({
    label: 'blockmap exists',
    ok: Boolean(blockmap),
    detail: paths.blockmap
  })
  const blockmapCoverage = inspectBlockmap(paths.installer, paths.blockmap)
  checks.push({
    label: 'blockmap covers installer with valid block checksums',
    ok: blockmapCoverage.ok,
    detail: blockmapCoverage.detail
  })
  checks.push({
    label: 'win-unpacked executable exists',
    ok: Boolean(unpackedExe),
    detail: paths.unpackedExe
  })
  checks.push({
    label: 'win-unpacked executable has MZ header',
    ok: isMz(paths.unpackedExe),
    detail: paths.unpackedExe
  })
  checks.push({
    label: 'app.asar exists',
    ok: Boolean(appAsar),
    detail: paths.appAsar
  })

  for (const [key, { label }] of Object.entries(EXTRA_RESOURCES)) {
    checks.push({
      label: `${label} exists`,
      ok: (extraResources[key]?.size ?? 0) > 0,
      detail: paths[key]
    })
  }
  checks.push({
    label: 'reminder companion has MZ header',
    ok: Boolean(extraResources.reminderCompanion) && isMz(paths.reminderCompanion),
    detail: paths.reminderCompanion
  })

  if (manifest && manifestErrors.length === 0) {
    checks.push({
      label: 'installer size matches build manifest',
      ok: Boolean(installer) && installer.size === manifest.installer.size,
      detail: `actual=${installer?.size ?? 'missing'} expected=${manifest.installer.size}`
    })
    checks.push({
      label: 'installer sha256 matches build manifest',
      ok: Boolean(installer) && installer.sha256 === manifest.installer.sha256,
      detail: `actual=${installer?.sha256 ?? 'missing'} expected=${manifest.installer.sha256}`
    })
    checks.push({
      label: 'blockmap size matches build manifest',
      ok: Boolean(blockmap) && blockmap.size === manifest.blockmap.size,
      detail: `actual=${blockmap?.size ?? 'missing'} expected=${manifest.blockmap.size}`
    })
    checks.push({
      label: 'blockmap sha256 matches build manifest',
      ok: Boolean(blockmap) && blockmap.sha256 === manifest.blockmap.sha256,
      detail: `actual=${blockmap?.sha256 ?? 'missing'} expected=${manifest.blockmap.sha256}`
    })
    if (manifest.extraResources) {
      for (const [key, { label }] of Object.entries(EXTRA_RESOURCES)) {
        const actual = extraResources[key]
        const expected = manifest.extraResources[key]
        checks.push({
          label: `${label} size matches build manifest`,
          ok: actual?.size === expected.size,
          detail: `actual=${actual?.size ?? 'missing'} expected=${expected.size}`
        })
        checks.push({
          label: `${label} sha256 matches build manifest`,
          ok: actual?.sha256 === expected.sha256,
          detail: `actual=${actual?.sha256 ?? 'missing'} expected=${expected.sha256}`
        })
      }
    }
  }

  return {
    ok: checks.every((item) => item.ok),
    checks,
    actual: {
      releaseDir,
      version,
      installer,
      blockmap,
      unpackedExe,
      appAsar,
      ...extraResources,
      manifestPath: join(releaseDir, MANIFEST_NAME)
    }
  }
}

module.exports = {
  MANIFEST_NAME,
  createReleaseManifest,
  fileInfo,
  inspectBlockmap,
  releasePaths,
  verifyReleaseArtifacts
}
