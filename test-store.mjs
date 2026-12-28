/**
 * 存储层离线验证：不启动 DSH，只用临时 DSH_HOME 测纯逻辑。
 * 覆盖：工作区隔离 / 一条一事 / 主题词命中 / 编辑留痕 / 归档不删 /
 *       书架一行流 / 压缩锚增量 / 不交模型传参的字段。
 */
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  addTarget, archiveEntry, editEntry, getTarget, indexShadowed, loadWorkspace,
  queryEntries, renameTarget, renderShelf, saveWorkspace, selectTarget, setTarget,
  workspaceDir, workspaceKey, writeEntry, getEntry, localDate,
} from './store.js'

const home = mkdtempSync(join(tmpdir(), 'dsh-wm-test-'))
let failed = 0
const ok = (cond, msg) => { if (cond) console.log('ok  - ' + msg); else { console.error('FAIL: ' + msg); failed++ } }

try {
  const A = 'workspace-A-星夜'
  const B = 'workspace-B-别的'
  ok(workspaceKey(A) !== workspaceKey(B), '不同工作区得到不同存储目录')
  ok(workspaceDir(A, home).startsWith(home), '存储目录落在 DSH_HOME 下')
  ok(!/[\\/:*?"<>|]/.test(workspaceKey(A)), '目录名不含路径分隔符或非法字符')

  setTarget(A, '星夜', home)
  ok(getTarget(A, home) === '星夜', '跟随对象由用户手填并落盘')
  ok(getTarget(B, home) === '', '另一工作区没有继承跟随对象')

  const a = loadWorkspace(A, home)
  const first = writeEntry(a, {
    title: '约定：元旦发 v1.13 视频',
    category: '约定',
    keywords: ['v1.13', '元旦', '视频'],
    body: '定下 12-31 发《她有手了》，元旦礼，便携版免费。',
    sourceSeqs: [12, 13],
    // 试图伪造自动字段
    date: '1999-01-01',
    createdAt: 1,
    status: '已归档',
    sourceSessionId: '伪造',
  }, { sourceSessionId: 'sess-A-1' })
  ok(first.date !== '1999-01-01', '日期由插件自动记，模型传值不生效')
  const ts = Date.parse('2026-12-28T17:00:00Z')
  const ld = new Date(ts)
  const expectLocalDate = `${ld.getFullYear()}-${String(ld.getMonth() + 1).padStart(2, '0')}-${String(ld.getDate()).padStart(2, '0')}`
  ok(localDate(ts) === expectLocalDate, 'date 取宿主本地日期，不是 UTC 日')
  ok(first.createdAt > 1, 'createdAt 由插件自动记')
  ok(first.sourceSeqs.length === 2, '来源 seq 保留')
  ok(first.sourceSessionId === 'sess-A-1', '来源会话由插件自动记')
  ok(first.status === '已归档', '归档状态仍允许显式写入（正常写入默认悬着）')

  const second = writeEntry(a, {
    title: '未了结：孤岛地图还没浇水',
    category: '未了结',
    keywords: ['孤岛', '地图', '浇水'],
    body: '破楼那张图够大，边界要围上水，还没做。',
    sourceSeqs: [44],
  }, { sourceSessionId: 'sess-A-1' })
  ok(second.status === '悬着', '默认状态为悬着')
  ok(a.entries.length === 2, '一条一事，写两条即两条')

  saveWorkspace(A, a, home)
  ok(existsSync(join(workspaceDir(A, home), 'entries.json')), 'temp + rename 后条目文件存在')

  const reloaded = loadWorkspace(A, home)
  const hit = queryEntries(reloaded, { keyword: '浇水' })
  ok(hit.length === 1 && hit[0].id === second.id, '关键词命中正文')
  ok(queryEntries(reloaded, { keyword: '孤岛' })[0]?.id === second.id, '主题词命中（问法不等于正文）')
  ok(queryEntries(reloaded, { category: '约定' }).length === 1, '类别过滤')
  ok(queryEntries(reloaded, { status: '已归档' })[0]?.id === first.id, '状态过滤')
  ok(queryEntries(reloaded, { keyword: '元旦' })[0]?.excerpt.length <= 240, 'query 只返回片段，不返回全文堆')
  ok(queryEntries(reloaded, {}, 1).length === 1, 'top N 限制生效')

  const b = loadWorkspace(B, home)
  ok(b.entries.length === 0, '另一工作区读不到 A 的条目（隔离）')
  ok(queryEntries(b, { keyword: '浇水' }).length === 0, '另一工作区检索无结果')

  const edited = editEntry(reloaded, { id: second.id, title: '未了结：孤岛地图已围水', status: '已归档' })
  ok(edited.title.endsWith('已围水'), '编辑改标题')
  ok(edited.status === '已归档', '归档即状态流转')
  ok(Array.isArray(edited.history) && edited.history.length === 1, '编辑留痕')
  ok(edited.history[0].title === '未了结：孤岛地图还没浇水', '旧值留在 history')
  ok(getEntry(reloaded, second.id) !== undefined, '归档不删条目')
  ok(edited.sourceSeqs.length === 1, '编辑后来源 seq 不丢')
  try { editEntry(reloaded, { id: 'missing' }); ok(false, '不存在的条目应报错') }
  catch { ok(true, '不存在的条目报错') }

  const shelf = renderShelf(reloaded, 10)
  ok(shelf.startsWith('记忆书架（跟随对象：星夜）'), '书架标明跟随对象')
  ok(renderShelf(reloaded, 10, '测试').startsWith('记忆书架（测试 › 星夜）'), '书架头部带工作区 › 对象，显式化作用域')
  ok(shelf.split('\n').length === 3, '一行一条，两条即两行')
  ok(shelf.includes('| 悬着 |') === false && /\| 已归档$/.test(shelf.split('\n')[2] || ''), '书架带状态')
  ok(renderShelf({ entries: [], target: '' }) === '', '空书架不注入，零上下文成本')

  const idx = indexShadowed(reloaded, { shadowedSeqs: [1, 2, 3], shadowedRange: { start: 1, end: 3 } })
  ok(idx.added === 3, '压缩锚首次并入 3 条')
  const idx2 = indexShadowed(reloaded, { shadowedSeqs: [2, 3, 4] })
  ok(idx2.added === 1 && idx2.total === 4, '增量并入，已存在的不重复')
  ok((loadWorkspace(A, home).shadowIndex ?? []).length === 0, '索引只落在当前快照，未保存前不污染磁盘')

  const raw = JSON.parse(readFileSync(join(workspaceDir(A, home), 'entries.json'), 'utf8'))
  ok(raw.entries.length === 2, '磁盘仍是保存时的两条（编辑未回写）')

  // 多对象：稳定 id / 改名不动条目 / 切换后硬隔离 / 回写不丢别的对象
  const added = addTarget(A, '星璃', home)
  ok(added.targets.length === 2 && added.targets[0].id === 'default', '新增对象保留原 default 的 id')
  const scoped = loadWorkspace(A, home)
  ok(scoped.activeTargetId === added.activeTargetId && scoped.targetName === '星璃', '新增后激活新对象')
  ok(scoped.entries.length === 0 && scoped._allEntries.length === 2, '新对象看不到旧对象条目，但盘上没丢')
  const other = writeEntry(scoped, { title: '未了结：星璃的事', category: '未了结', body: '只在星璃名下' })
  ok(other.targetId === added.activeTargetId, '条目归属由插件按当前对象写死')
  ok(writeEntry(scoped, { title: '伪造归属', body: 'x', targetId: 'default' }).targetId === added.activeTargetId, '模型传 targetId 不采信')
  saveWorkspace(A, scoped, home)
  ok(loadWorkspace(A, home)._allEntries.length === 4, '回写合并，两个对象条目都在')
  const renamed = renameTarget(A, added.activeTargetId, '星璃改', home)
  ok(renamed.name === '星璃改' && renamed.targets[0].name === '星夜', '改名只动名字，不影响别的对象的名字')
  ok(loadWorkspace(A, home).entries.some(e => e.targetId === added.activeTargetId), '改名后条目的 targetId 不用迁移')
  const back = selectTarget(A, 'default', home)
  const backSnap = loadWorkspace(A, home)
  ok(back.name === '星夜' && backSnap.entries.length === 2, '切回原对象，只看到原来两条')
  ok(queryEntries(backSnap, { keyword: '星璃' }).length === 0, '检索天然限当前对象')
  ok(renderShelf(backSnap, 10).startsWith('记忆书架（跟随对象：星夜）'), '书架标题随当前对象变')
  try { getEntry(backSnap, other.id) === undefined ? ok(true, 'getEntry 看不到别的对象条目') : ok(false, 'getEntry 越界') }
  catch { ok(true, 'getEntry 越界被拒') }
  ok(getTarget(A, home) === '星夜', '兼容口读当前对象名')
} finally {
  rmSync(home, { recursive: true, force: true })
}
console.log(failed === 0 ? '\n=== store 全绿 ===' : `\n=== ${failed} 处失败 ===`)
process.exitCode = failed === 0 ? 0 : 1
