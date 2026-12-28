/**
 * 设置页 host API + trust fence + 工作区隔离回归测试（不碰真实 DSH 数据）。
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'dsh-wm-api-'))
process.env.DSH_HOME = root
const { structuralRejection, rejectionFor, createSettingsApi, API_PREFIX } = await import('./settings.js')
const { loadWorkspace, writeEntry, saveWorkspace, setTarget } = await import('./store.js')

let failed = 0
const ok = (cond, msg) => { if (cond) console.log('ok  - ' + msg); else { console.error('FAIL: ' + msg); failed++ } }

const WS = { id: 'ws-main', title: '星夜工作区', sessionId: 'sess-1' }
const REGISTRY = [{ id: 'ws-main', title: '星夜工作区' }, { id: 'ws-other2', title: '别的工作区' }]
let resolved = WS
const state = { enabled: true, shelfEnabled: true, shelfMaxItems: 40, target: '' }
const api = createSettingsApi({
  state: () => ({ ...state }),
  patch: patch => Object.assign(state, patch),
  setTarget: (id, value) => setTarget(id, value),
  resolve: s => (s?.id === 'sess-1' ? resolved : null),
  listWorkspaces: () => REGISTRY,
  // 第一个是 Ungrouped 会话，第二个才是真有工作区的
  currentSession: () => [{ id: 'sess-ungrouped' }, { id: 'sess-1' }],
  connection: () => undefined,
})

const req = (over = {}) => ({
  url: API_PREFIX + (over.path ?? '/status'),
  method: over.method ?? 'GET',
  headers: { host: '127.0.0.1:3080', ...(over.headers ?? {}) },
  socket: { remoteAddress: over.address ?? '127.0.0.1' },
  async *[Symbol.asyncIterator]() { if (over.body !== undefined) yield Buffer.from(JSON.stringify(over.body)) },
})
const res = () => ({ status: 0, body: '', writeHead(s) { this.status = s }, end(b) { this.body = b } })
const call = async over => { const r = res(); await api(req(over), r); return { status: r.status, ...JSON.parse(r.body) } }

try {
  ok(structuralRejection(req()) === undefined, 'loopback + 同域放行')
  ok(structuralRejection(req({ address: '192.168.1.9' })) === 403, '非 loopback 拒绝')
  ok(structuralRejection(req({ headers: { host: 'evil.example' } })) === 403, 'DNS rebinding Host 拒绝')
  ok(structuralRejection(req({ headers: { 'sec-fetch-site': 'cross-site' } })) === 403, '跨站 fetch 拒绝')
  ok(structuralRejection(req({ headers: { origin: 'http://evil.example' } })) === 403, 'Origin 不匹配拒绝')
  ok(rejectionFor(req(), { admit: () => ({ rejection: 401 }) }) === 401, '复用内核 admission 拒绝结果')
  ok((await call({ headers: { origin: 'http://evil.example' } })).status === 403, 'API 层真的拦下跨域')

  setTarget(WS.id, '星夜')
  const snap = loadWorkspace(WS.id)
  const e1 = writeEntry(snap, { title: '约定：元旦发视频', category: '约定', keywords: ['元旦'], body: '12-31 发《她有手了》' }, { sourceSessionId: 'sess-1' })
  const e2 = writeEntry(snap, { title: '未了结：孤岛没浇水', category: '未了结', keywords: ['孤岛'], body: '边界还没围上水' }, { sourceSessionId: 'sess-1' })
  saveWorkspace(WS.id, snap)

  const status = await call()
  ok(status.status === 200 && status.target === '星夜', '/status 返回跟随对象')
  ok(status.workspace?.id === WS.id && status.total === 2, '/status 只列当前工作区')
  ok(status.entries.length === 2, '表格拿到两条')
  ok(status.shelf.includes('记忆书架（星夜工作区 › 星夜）'), '书架标明工作区 › 跟随对象')

  const forged = await call({ method: 'POST', path: '/status', body: { workspaceId: 'ws-other' } })
  ok(forged.status === 404, '未知路由不因请求体改变')

  const q = await call({ method: 'POST', path: '/query', body: { keyword: '浇水', workspaceId: 'ws-other' } })
  ok(q.items.length === 1 && q.items[0].id === e2.id, '/query 忽略伪造的 workspaceId，只查当前工作区')
  ok((await call({ method: 'POST', path: '/query', body: { keyword: '别的工作区的秘密' } })).items.length === 0, '查不到别区内容')

  const edit = await call({ method: 'POST', path: '/edit', body: { id: e1.id, title: '约定：改到 1-1 发' } })
  ok(edit.status === 200, '/edit 成功')
  ok(loadWorkspace(WS.id).entries.find(x => x.id === e1.id)?.title === '约定：改到 1-1 发', '编辑已落盘')
  ok(loadWorkspace(WS.id).entries.length === 2, '编辑不增不删')

  const arc = await call({ method: 'POST', path: '/archive', body: { id: e2.id } })
  ok(arc.status === 200 && arc.entry.status === '已归档', '/archive 改状态')
  ok(loadWorkspace(WS.id).entries.length === 2, '归档不删条目')

  const renamed = await call({ method: 'POST', path: '/target', body: { action: 'rename', name: '星夜' } })
  ok(renamed.name === '星夜' && loadWorkspace(WS.id).targetName === '星夜', '当前对象改名落盘')

  // 多对象：新增 → 切换 → 条目/书架/检索全跟着换，旧对象读不到新对象
  const added = await call({ method: 'POST', path: '/target', body: { action: 'add', name: '星璃' } })
  ok(added.targets.length === 2 && added.name === '星璃', '新增第二个跟随对象')
  const st2 = await call()
  ok(st2.activeTargetId === added.activeTargetId && st2.target === '星璃', '新增后自动切到新对象')
  ok(st2.entries.length === 0 && st2.total === 0 && !st2.shelf, '新对象的表格与书架是空的（隔离）')
  ok((await call({ method: 'POST', path: '/query', body: { keyword: '浇水' } })).items.length === 0, '新对象检索不到旧对象条目')
  const newSnap = loadWorkspace(WS.id)
  const secret = writeEntry(newSnap, { title: '未了结：星璃的私事', category: '未了结', body: '只在星璃名下' }, { sourceSessionId: 'sess-1' })
  saveWorkspace(WS.id, newSnap)
  ok(loadWorkspace(WS.id)._allEntries.length === 3, '两个对象的条目都留在盘上')
  const back = await call({ method: 'POST', path: '/target', body: { action: 'select', id: 'default' } })
  ok(back.name === '星夜', '切回原对象')
  const st3 = await call()
  ok(st3.entries.length === 2 && st3.shelf.includes('记忆书架（星夜工作区 › 星夜）'), '切回后书架与表格恢复为原对象')
  ok(!st3.entries.some(x => x.id === secret.id), '原对象看不到新对象的条目')
  ok((await call({ method: 'POST', path: '/edit', body: { id: secret.id, title: '越权改' } })).status === 400, '改不到别的对象条目')
  ok((await call({ method: 'POST', path: '/archive', body: { id: secret.id } })).status === 400, '归档不到别的对象条目')
  ok((await call({ method: 'POST', path: '/target', body: { action: 'select', id: 'not-exist' } })).status === 400, '不存在的对象拒绝切换')
  ok((await call({ method: 'POST', path: '/target', body: { action: 'add', name: '星夜' } })).status === 400, '同名对象拒绝新增')

  // 工作区：设置页可切换管理作用域、新增对象时可指定工作区
  const st0 = await call()
  ok(st0.workspaces.length === 2 && st0.workspace.id === WS.id, '/status 列出全部工作区，默认看会话工作区')
  ok(st0.sessionWorkspace?.id === WS.id && st0.workspace.isSessionWorkspace === true, '同时报出会话工作区（工具/书架作用域）')
  const sw = await call({ method: 'POST', path: '/workspace', body: { id: 'ws-other2' } })
  ok(sw.status === 200 && sw.workspace.id === 'ws-other2', '切换管理作用域到另一工作区')
  const stOther = await call()
  ok(stOther.workspace.id === 'ws-other2' && stOther.workspace.isSessionWorkspace === false, '切换后查看的是别区')
  ok(stOther.sessionWorkspace.id === WS.id, '会话工作区不跟着切（工具/书架仍锁原区）')
  ok(stOther.entries.length === 0 && stOther.total === 0, '别区是干净的空书架与空表格')
  const addedOther = await call({ method: 'POST', path: '/target', body: { action: 'add', name: '别区的对象', workspaceId: 'ws-other2' } })
  ok(addedOther.workspaceId === 'ws-other2' && addedOther.name === '别区的对象', '新增对象时指定工作区')
  ok((await call()).targets.some(x => x.name === '别区的对象'), '对象落在指定工作区')
  ok(loadWorkspace(WS.id).targets.every(t => t.name !== '别区的对象'), '主区没有被塞进别区对象')
  ok((await call({ method: 'POST', path: '/workspace', body: { id: 'evil' } })).status === 400, '注册表外的工作区 id 拒绝切换')
  ok((await call({ method: 'POST', path: '/target', body: { action: 'add', name: 'x', workspaceId: 'evil' } })).status === 400, '注册表外的 id 拒绝创建对象')
  ok((await call({ method: 'POST', path: '/edit', body: { id: e1.id, title: '越区改' } })).status === 400, '管理作用域切走后改不到原区条目')
  await call({ method: 'POST', path: '/workspace', body: { id: WS.id } })
  ok((await call()).entries.length === 2, '切回主区，两条条目完好')

  resolved = null
  const denied = await call()
  ok(denied.status === 409, '无法确定工作区时整个 API 拒绝服务')
} finally {
  rmSync(root, { recursive: true, force: true })
}
console.log(failed === 0 ? '\n=== api 全绿 ===' : `\n=== ${failed} 处失败 ===`)
process.exitCode = failed === 0 ? 0 : 1
