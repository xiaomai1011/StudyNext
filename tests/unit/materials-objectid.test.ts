import { describe, expect, it } from 'vitest'
import { parseMaterialList } from '../../src/main/integrations/chaoxing/parsers'

const OBJECT_ID_PDF = 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'
const OBJECT_ID_PPTX = 'obj_ppt-2026_abcdef1234567890'
const OBJECT_ID_DOCX = 'a'.repeat(64)

describe('资料列表 objectId 提取', () => {
  it('从 ul 的 objectId 属性提取 PDF/PPTX/DOCX 文件标识', () => {
    const html = `
      <ul class="dataBody_td" type="pdf" id="1001" dataname="第一章讲义.pdf" objectId="${OBJECT_ID_PDF}">
        <li class="dataBody_file" onclick="toOpen('%E7%AC%AC%E4%B8%80%E7%AB%A0%E8%AE%B2%E4%B9%89.pdf','pdf',1001,'','','',2,1,'100001001','enc','','1794478873280','')"></li>
        <li class="dataBody_size_stu"> 2MB </li>
      </ul>
      <ul class="dataBody_td" type="ppt" id="1002" dataname="第二章.pptx" objectId="${OBJECT_ID_PPTX}">
        <li class="dataBody_size_stu"> 5MB </li>
      </ul>
      <ul class="dataBody_td" type="doc" id="1003" dataname="第三章.docx" objectId="${OBJECT_ID_DOCX}">
        <li class="dataBody_size_stu"> 1MB </li>
      </ul>
    `
    const items = parseMaterialList(html)
    expect(items).toHaveLength(3)
    expect(items[0]?.objectId).toBe(OBJECT_ID_PDF)
    expect(items[1]?.objectId).toBe(OBJECT_ID_PPTX)
    expect(items[2]?.objectId).toBe(OBJECT_ID_DOCX)
    // 既有字段语义保持不变
    expect(items[0]).toMatchObject({
      externalId: 'material:1001',
      name: '第一章讲义.pdf',
      kind: 'file'
    })
    expect(items[1]).toMatchObject({ fileType: 'pptx', size: '5MB' })
    expect(items[2]).toMatchObject({ fileType: 'docx', size: '1MB' })
  })

  it('文件夹的 objectId 一律忽略（含空值与非空属性）', () => {
    const html = `
      <ul class="dataBody_td" type="afolder" id="2001" dataname="课件" objectId="">
        <li class="dataBody_file" onclick="toOpen('%E8%AF%BE%E4%BB%B6','afolder',2001,'','','',2,1,'100001001','enc','','1794478873280','')"></li>
      </ul>
      <ul class="dataBody_td" type="afolder" data-id="2002" data-enc="folder-enc" dataname="归档" objectId="${OBJECT_ID_PDF}">
        <li class="dataBody_size_stu"> - </li>
      </ul>
    `
    const items = parseMaterialList(html)
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({ kind: 'folder', folderDataId: '2001' })
    expect(items[1]).toMatchObject({
      kind: 'folder',
      folderDataId: '2002',
      folderEnc: 'folder-enc'
    })
    expect(items[0]?.objectId).toBeUndefined()
    expect(items[1]?.objectId).toBeUndefined()
    expect(items.every((item) => !('objectId' in item))).toBe(true)
  })

  it('ul 属性缺失时兼容 toOpen 第 4/5 个参数，并优先使用属性值', () => {
    const html = `
      <ul class="dataBody_td" type="pdf" id="3001" dataname="旧版讲义.pdf">
        <li class="dataBody_file" onclick="toOpen('x','pdf',3001,'a1b2c3d4e5f60718293a4b5c','','',2,1,'154','enc','','1','')"></li>
      </ul>
      <ul class="dataBody_td" type="docx" id="3002" dataname="旧版作业.docx">
        <li class="dataBody_file" onclick="toOpen('y','docx',3002,'','Z9y8x7w6v5u4t3s2r1q0p9o8','',2,1,'154','enc','','1','')"></li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="3003" dataname="属性优先.pdf" objectId="${OBJECT_ID_PDF}">
        <li class="dataBody_file" onclick="toOpen('z','pdf',3003,'','a1b2c3d4e5f60718293a4b5c','',2,1,'154','enc','','1','')"></li>
      </ul>
    `
    const items = parseMaterialList(html)
    expect(items[0]?.objectId).toBe('a1b2c3d4e5f60718293a4b5c')
    expect(items[1]?.objectId).toBe('Z9y8x7w6v5u4t3s2r1q0p9o8')
    expect(items[2]?.objectId).toBe(OBJECT_ID_PDF)
  })

  it('拒绝空值、过短、超长、带空格和 URL 形式的 objectId', () => {
    const tooLong = 'b'.repeat(65)
    const html = `
      <ul class="dataBody_td" type="pdf" id="4001" dataname="空值.pdf" objectId="">
        <li class="dataBody_size_stu"> 1KB </li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="4002" dataname="过短.pdf" objectId="abc123">
        <li class="dataBody_size_stu"> 1KB </li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="4003" dataname="超长.pdf" objectId="${tooLong}">
        <li class="dataBody_size_stu"> 1KB </li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="4004" dataname="空格.pdf" objectId="has space 1234567890">
        <li class="dataBody_size_stu"> 1KB </li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="4005" dataname="链接.pdf" objectId="https://p.ananas.chaoxing.com/star3/origin/a.pdf">
        <li class="dataBody_size_stu"> 1KB </li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="4006" dataname="参数过短.pdf">
        <li class="dataBody_file" onclick="toOpen('x','pdf',4006,'','f06af491','',2,1,'154','enc','','1','')"></li>
      </ul>
      <ul class="dataBody_td" type="pdf" id="4007" dataname="参数链接.pdf">
        <li class="dataBody_file" onclick="toOpen('x','pdf',4007,'','https://p.ananas.chaoxing.com/star3/origin/b.pdf','',2,1,'154','enc','','1','')"></li>
      </ul>
    `
    const items = parseMaterialList(html)
    expect(items).toHaveLength(7)
    expect(items.map((item) => item.objectId)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    ])
    expect(items.every((item) => !('objectId' in item))).toBe(true)
  })
})
