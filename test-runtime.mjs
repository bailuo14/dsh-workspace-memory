/**
 * 加载层回归：把插件临时放进 rc2 安装层 node_modules 下真·import + apply()。
 * 补 store/api 离线测试没覆盖的那层：defineTool 参数、挂点、书架注入、压缩锚。
 * 用法：node test-runtime.mjs
 */
import { cpSync, mkdirSync, rmSync, mkdtempSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const SRC = resolve(fileURLToPath(new URL('.', import.meta.url)))
const RC2 = process.env.DSH_RC2_MODULES || 'D:/文档/deepseek-harness/versions/0.2.0-rc.2/node_modules'
if (!existsSync(RC2)) {
  console.log('skip - runtime 层需要真实 DSH 0.2.0-rc.2 安装层；设 DSH_RC2_MODULES 指向其 node_modules 后重跑')
  process.exit(0)
}
const TARGET = join(RC2, 'dsh-workspace-memory-test')
const HOME = mkdtempSync(join(tmpdir(), 'dsh-wm-runtime-'))
const FILES = ['index.js', 'store.js', 'settings.js', 'client.js', 'package.json']

const CHILD = `
const assert = (cond, msg) => { if (!cond) throw new Error('FAIL: ' + msg); else console.log('ok  - ' + msg) }
const m = await import('./index.js')
const st = await import('./store.js')

assert(m.name === 'workspace-memory', '插件名')
assert(m.inject.includes('sessions') && m.inject.includes('tools'), '硬依赖最小集')

const WS = { id: 'ws-runtime', title: '运行时工作区', sessionId: 'sess-R' }
const session = { id: 'sess-R', seq: 12, header: { id: 'sess-R', cwd: 'F:/workspace' } }
const registry = { list: () => [
  { id: WS.id, title: WS.title, path: 'F:/workspace', sessionIds: ['sess-R'] },
  { id: 'ws-other', title: '别区', path: 'G:/other', sessionIds: ['sess-X'] },
] }

const tools = [], events = [], routes = []
const ctx = {
  tools: { register: t => tools.push(t) },
  on: (n, fn) => events.push([n, fn]),
  inject: (deps, cb) => cb({ webServer: { register: r => { routes.push(r); return () => {} } }, effect: fn => fn() }),
  get: k => k === 'workspaceRegistry' ? registry : undefined,
  sessions: { list: () => [session] },
  logger: { warn: () => {}, info: () => {} },
}
m.apply(ctx, { enabled: true, shelfEnabled: true, shelfMaxItems: 40, target: '' })

const names = tools.map(t => t.name)
assert(JSON.stringify(names) === JSON.stringify(['memory_query','memory_write','memory_edit','memory_archive']), '四个工具按序注册（无删除工具）')
assert(!names.some(n => /delete|remove/.test(n)), '不注册删除类工具')
assert(events.some(([n]) => n === 'agent/pre-step'), '书架挂在 agent/pre-step')
assert(events.some(([n]) => n === 'session/event'), '压缩锚挂 session/event')
assert(routes.length === 1 && routes[0].kind === 'prefix' && routes[0].path === '/api/workspace-memory', '设置页 API 路由')

const tool = n => tools.find(t => t.name === n)
const exec = { agent: { session } }
const call = async (n, args) => JSON.parse(await tool(n).execute(args ?? {}, exec))

st.setTarget(WS.id, '星夜')
const wrote = await call('memory_write', {
  title: '约定：元旦发 v1.13', category: '约定', keywords: '元旦,视频',
  body: '12-31 发《她有手了》',
  // 伪造自动字段，应被忽略
  date: '1999-01-01', id: 'fake', sourceSessionId: 'fake',
})
assert(wrote.written?.id && wrote.written.id !== 'fake', '写入生成插件侧 id')
assert(wrote.written.date !== '1999-01-01', '日期不采信模型传参')

const snap = st.loadWorkspace(WS.id)
assert(snap.entries[0].sourceSessionId === 'sess-R', '来源会话由插件自动记')
assert(snap.entries[0].sourceSeqs.includes(11), '来源 seq 由插件自动记（session.seq - 1）')

const q = await call('memory_query', { keyword: '浇水' })
assert(q.items.length === 0, '无关关键词无命中')
const q2 = await call('memory_query', { keyword: '元旦', workspaceId: 'ws-other' })
assert(q2.items.length === 1, 'query 忽略伪造的 workspaceId')
assert(q2.workspace === WS.title, 'query 报的是当前工作区')

const ed = await call('memory_edit', { id: wrote.written.id, title: '约定：改到 1-1' })
assert(ed.edited?.title === '约定：改到 1-1', '编辑生效')
assert(Array.isArray(st.loadWorkspace(WS.id).entries[0].history), '编辑留痕')
const arc = await call('memory_archive', { id: wrote.written.id })
assert(arc.archived?.status === '已归档', '归档改状态')
assert(st.loadWorkspace(WS.id).entries.length === 1, '归档不删条目')

// 书架注入：step 1 追加到 decision.messages 末尾
const preStep = events.find(([n]) => n === 'agent/pre-step')[1]
const decision = { kind: 'ok', messages: [{ role: 'user', content: [] }] }
const out = await preStep({ agent: exec.agent, step: 1, signal: { aborted: false } }, async () => decision)
assert(out.messages.length === 2, '书架注入一条末尾消息')
assert(out.messages[0] === decision.messages[0], '历史前缀一字未动')
assert(out.messages[1].source?.kind === 'workspace-memory', '注入消息带可识别来源')
assert(out.messages[1].content[0].text.includes('记忆书架（运行时工作区 › 星夜）'), '书架头部显式带工作区 › 对象')
const out2 = await preStep({ agent: exec.agent, step: 2, signal: { aborted: false } }, async () => decision)
assert(out2.messages.length === 1, 'step 2 不重复注入')

// 压缩锚：compaction/summary 事件增量并入
const onEvent = events.find(([n]) => n === 'session/event')[1]
onEvent(session, { type: 'compaction/summary', data: { shadowedSeqs: [1,2,3], shadowedRange: { start: 1, end: 3 } } })
onEvent(session, { type: 'compaction/summary', data: { shadowedSeqs: [2,3,4] } })
const s2 = st.loadWorkspace(WS.id)
assert((s2.shadowIndex ?? []).length === 4, '压缩锚增量去重 4 个 seq')
onEvent(session, { type: 'user/message', data: {} })
assert((st.loadWorkspace(WS.id).shadowIndex ?? []).length === 4, '非压缩事件不动索引')

// 多对象：切换后工具侧读/写/书架全限当前对象
const added = st.addTarget(WS.id, '星璃')
assert(added.targets.length === 2, '新增第二个跟随对象')
assert((await call('memory_query', { keyword: '元旦' })).items.length === 0, '切到新对象后工具查不到旧对象条目')
assert((await call('memory_query', {})).target === '星璃', 'query 报当前对象名')
const w2 = await call('memory_write', { title: '未了结：星璃的事', category: '未了结', body: '只在星璃名下' })
assert(w2.written?.id, '新对象可写入')
assert(st.loadWorkspace(WS.id)._allEntries.length === 2, '两个对象的条目都留在盘上')
const shelfOther = await preStep({ agent: exec.agent, step: 1, signal: { aborted: false } }, async () => decision)
assert(shelfOther.messages[1].content[0].text.includes('星璃') && !shelfOther.messages[1].content[0].text.includes('元旦发 v1.13'), '书架内容随当前对象整体换掉')
st.selectTarget(WS.id, 'default')
assert((await call('memory_query', { keyword: '元旦' })).items.length === 1, '切回后工具立刻看到旧对象条目')
assert((await call('memory_edit', { id: w2.written.id, title: '越权' })).error, '改不到别的对象条目')
assert((await call('memory_archive', { id: w2.written.id })).error, '归档不到别的对象条目')

// 工作区跟随：设置页切到哪，四工具与书架就一起跟到哪
const callApi = async (path, body) => {
  const req = {
    url: '/api/workspace-memory' + path, method: body ? 'POST' : 'GET',
    headers: { host: '127.0.0.1:3080' }, socket: { remoteAddress: '127.0.0.1' },
    async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)) },
  }
  let out
  await routes[0].handler(req, { writeHead() {}, end(b) { out = JSON.parse(b) } })
  return out
}
const switched = await callApi('/workspace', { id: 'ws-other' })
assert(switched.workspace?.id === 'ws-other', '设置页切到另一个工作区')
const apiStatus = await callApi('/status')
assert(apiStatus.workspace.id === 'ws-other' && apiStatus.sessionWorkspace.id === WS.id, '当前作用域与会话本来归属分开显示')
const beforeCount = st.loadWorkspace(WS.id)._allEntries.length
await call('memory_write', { title: '约定：切区后跟到新区', category: '约定', body: 'x' })
assert(st.loadWorkspace(WS.id)._allEntries.length === beforeCount, '工具不再写原会话工作区')
assert(st.loadWorkspace('ws-other')._allEntries.length === 1, '工具写入跟着切到别区')
assert((await call('memory_query', {})).workspace === '别区', 'query 报的是当前跟随的工作区')
assert((await callApi('/workspace', { id: 'not-registered' })).error, '注册表外的工作区 id 被拒')
await callApi('/workspace', { id: WS.id })
assert((await call('memory_query', {})).workspace === WS.title, '切回会话工作区后恢复')

// 归属不可猜：会话不属于任何工作区时拒绝
const denied = await tool('memory_write').execute({ title: 'x', body: 'y' }, { agent: { session: { id: 'sess-unknown', seq: 3 } } })
assert(JSON.parse(denied).error?.includes('不属于任何工作区'), '无工作区归属时拒绝写入')
assert(st.loadWorkspace('ws-other').entries.length === 1, '拒绝的写入没有落到别区')

// 会话切换自动对齐：先手动停在别区，换到属于原工作区的新会话后自动归位
await callApi('/workspace', { id: 'ws-other' })
assert((await callApi('/status')).workspace.id === 'ws-other', '手动切到别区')
const switchedAgent = { session: { id: 'sess-R2', seq: 3, header: { id: 'sess-R2', cwd: 'F:/workspace' } } }
const outSwitch = await preStep({ agent: switchedAgent, step: 1, signal: { aborted: false } }, async () => decision)
assert((await callApi('/status')).workspace.id === WS.id, '会话切换后 view 自动对齐到新会话工作区')
assert(outSwitch.messages[1].content[0].text.includes('记忆书架（运行时工作区 › 星夜）'), '切换后的书架头部已是新工作区')

console.log('\\n=== runtime 全绿 ===')
`

try {
  mkdirSync(TARGET, { recursive: true })
  for (const f of FILES) cpSync(join(SRC, f), join(TARGET, f))
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD], {
    cwd: TARGET, env: { ...process.env, DSH_HOME: HOME }, encoding: 'utf8',
  })
  if (r.stdout) process.stdout.write(r.stdout)
  if (r.stderr) process.stderr.write(r.stderr)
  if (r.status !== 0) { console.error(`子进程退出码 ${r.status}`); process.exitCode = 1 }
} finally {
  rmSync(TARGET, { recursive: true, force: true })
  rmSync(HOME, { recursive: true, force: true })
}
