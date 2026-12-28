/**
 * dsh-workspace-memory — 跟随对象 · 绑定工作区的记忆插件
 *
 * 设计稿：D:/AI/.lmstudio/Qwen3.8/DSH记忆RAG插件-设计稿.md（12-28 定稿）
 *
 * 真内核落点（0.2.0-rc.2 源码查证）：
 *  - 工具注册：ctx.tools.register(defineTool(...))，与 v0.5 思考剔除同代缝。
 *  - 书架常驻：官方 @deepseek-ai/dsh-time-context 的做法 ——
 *    ctx.on('agent/pre-step', ...)，往 decision.messages 末尾
 *    追加 createUserMessage；即请求热尾块，不动历史前缀。
 *  - 工作区：ctx.workspaceRegistry（@deepseek-ai/dsh-workspace），实体带 id /
 *    path / title / sessionIds；官方 README 明确「对模型不可见，不增加请求成本」。
 *  - 压缩锚：compaction/summary 事件 data 里的 shadowedSeqs；
 *    ctx.on('session/event', (session, event) => ...) 只读观察，不 append 事件，
 *    避开 "session append cannot reenter"。
 *
 * 红线：不碰 append-only 日志、不改 surface、不做自动提取、不记情绪、
 *       归属不交模型传参、不做删除（归档即销账）、不做跨工作区读写。
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import Schema from '@deepseek-ai/schemastery'
import {
  CATEGORIES, MAX_SHELF_ITEMS, DATA_DIR_NAME, archiveEntry, editEntry, getEntry,
  indexShadowed, loadWorkspace, queryEntries, renderShelf, resolveDshHome,
  saveWorkspace, workspaceDir, writeEntry,
} from './store.js'
import { API_PREFIX, createSettingsApi } from './settings.js'

export const name = 'workspace-memory'
export const inject = ['sessions', 'tools', 'workspaceRegistry']

/**
 * Cordis 的 ctx.get(name) 在未声明 inject 时会抛
 * "cannot get property ... without inject"，不是返回 undefined。
 * 所有可选服务读取都走这里，避免把启动/工具调用炸掉。
 */
export function serviceOf(ctx, name) {
  try { const got = ctx.get?.(name); if (got) return got } catch { /* fall through */ }
  try { return ctx[name] } catch { return undefined }
}

export const Config = Schema.object({
  enabled: Schema.boolean().default(true),
  shelfEnabled: Schema.boolean().default(true),
  shelfMaxItems: Schema.number().default(MAX_SHELF_ITEMS),
})

const textResult = value => [{ type: 'text', text: value }]
const json = value => JSON.stringify(value)

/** 当前会话所属工作区。只认 workspaceRegistry 里的实体，绝不靠角色卡/标题猜。 */
export function resolveWorkspace(ctx, session) {
  const registry = serviceOf(ctx, 'workspaceRegistry')
  if (!registry || typeof registry.list !== 'function') throw new Error('workspaceRegistry 不可用，无法确定归属，已拒绝操作')
  const sessionId = String(session?.id ?? session?.header?.id ?? '')
  if (!sessionId) throw new Error('拿不到当前会话 id，已拒绝操作')
  const list = registry.list()
  let found = list.find(w => Array.isArray(w.sessionIds) && w.sessionIds.includes(sessionId))
  if (!found) {
    const cwd = String(session?.header?.cwd ?? '')
    if (cwd) found = list.find(w => String(w.path ?? '').toLowerCase() === cwd.toLowerCase())
  }
  if (!found) throw new Error(`当前会话不属于任何工作区（${sessionId}），已拒绝操作`)
  return { id: String(found.id), title: String(found.title ?? ''), sessionId }
}

/** 从事件里取来源 seq：插件自动记，模型不传。 */
function sourceSeqsOf(session, exec) {
  const seq = exec?.agent?.session?.seq ?? session?.seq
  return Number.isSafeInteger(seq) && seq > 0 ? [seq - 1] : []
}

let ACTIVE_STATE = null

/** 当前作用域：默认跟随会话所属工作区；设置页切了工作区就跟着切。 */
function resolveActiveWorkspace(ctx, session) {
  const sessionWs = resolveWorkspace(ctx, session)
  const viewId = ACTIVE_STATE?.get?.().viewWorkspaceId
  if (!viewId || viewId === sessionWs.id) return sessionWs
  const registry = serviceOf(ctx, 'workspaceRegistry')
  const found = registry?.list?.().find(w => String(w.id) === String(viewId))
  return found ? { id: String(found.id), title: String(found.title ?? ''), sessionId: sessionWs.sessionId } : sessionWs
}

function withSnapshot(ctx, exec, mutate, readonly = false) {
  const cfg = ACTIVE_STATE?.get?.() ?? {}
  if (cfg.enabled === false) throw new Error('插件已停用')
  const ws = resolveActiveWorkspace(ctx, exec?.agent?.session)
  const snap = loadWorkspace(ws.id)
  const result = mutate({ snap, ws, session: exec?.agent?.session, cfg })
  if (!readonly) saveWorkspace(ws.id, snap)
  return { ws, result }
}

/** 压缩提交事件时把 shadowedSeqs 并入索引；纯逻辑可离线测。 */
export function onCompactionSummary(ctx, session, event) {
  if (event?.type !== 'compaction/summary') return null
  const ws = resolveWorkspace(ctx, session)
  const snap = loadWorkspace(ws.id)
  const added = indexShadowed(snap, event.data ?? {})
  if (added.added > 0) saveWorkspace(ws.id, snap)
  return { workspaceId: ws.id, ...added }
}

/** 启动自检：写一份 boot.json，用来确认插件真的被加载、依赖服务在不在。 */
export function reportBoot(ctx) {
  const dir = join(resolveDshHome(), DATA_DIR_NAME)
  mkdirSync(dir, { recursive: true })
  const info = {
    at: new Date().toISOString(),
    pid: process.pid,
    version: '0.3.0',
    workspaceRegistry: Boolean(serviceOf(ctx, 'workspaceRegistry')),
    sessionProjections: Boolean(serviceOf(ctx, 'sessionProjections')),
    tools: 4,
    shelfHook: 'agent/pre-step',
    compactionHook: 'session/event',
  }
  writeFileSync(join(dir, 'boot.json'), `${JSON.stringify(info, null, 2)}\n`, 'utf8')
  return info
}

export function apply(ctx, config) {
  console.log('[workspace-memory] apply entered')
  const logger = ctx.logger ?? console
  const current = {
    enabled: config.enabled !== false,
    shelfEnabled: config.shelfEnabled !== false,
    shelfMaxItems: Math.max(1, Math.min(MAX_SHELF_ITEMS, Number(config.shelfMaxItems) || MAX_SHELF_ITEMS)),
    viewWorkspaceId: null,
    lastSessionId: null,
  }
  const state = {
    get: () => ({ ...current }),
    patch(patch) {
      if (typeof patch.enabled === 'boolean') current.enabled = patch.enabled
      if (typeof patch.shelfEnabled === 'boolean') current.shelfEnabled = patch.shelfEnabled
      if (patch.shelfMaxItems !== undefined) current.shelfMaxItems = Math.max(1, Math.min(MAX_SHELF_ITEMS, Number(patch.shelfMaxItems) || MAX_SHELF_ITEMS))
      if (patch.viewWorkspaceId !== undefined) current.viewWorkspaceId = patch.viewWorkspaceId ? String(patch.viewWorkspaceId) : null
      if (patch.lastSessionId !== undefined) current.lastSessionId = patch.lastSessionId ? String(patch.lastSessionId) : null
      return state.get()
    },
  }
  ACTIVE_STATE = state

  // 跟随对象落在当前工作区的 meta 里，由设置页新增/改名/切换；模型不传这个参数。
  const query = (payload, exec) => withSnapshot(ctx, exec, ({ snap, ws }) => ({
    target: snap.targetName,
    activeTargetId: snap.activeTargetId,
    workspace: ws.title || ws.id,
    items: queryEntries(snap, payload ?? {}, payload?.limit ?? 5),
  }), true).result

  const write = (payload, exec) => withSnapshot(ctx, exec, ({ snap, ws, session }) => {
    const entry = writeEntry(snap, {
      title: payload?.title,
      category: payload?.category,
      keywords: payload?.keywords,
      body: payload?.body,
      status: payload?.status,
      sourceSeqs: sourceSeqsOf(session, exec),
      // date / id / createdAt / sourceSessionId 一律由 store 生成
    }, { sourceSessionId: ws.sessionId })
    return { written: { id: entry.id, date: entry.date, title: entry.title, status: entry.status } }
  }).result

  const edit = (payload, exec) => withSnapshot(ctx, exec, ({ snap }) => {
    const entry = editEntry(snap, payload ?? {})
    return { edited: { id: entry.id, title: entry.title, status: entry.status } }
  }).result

  const archive = (payload, exec) => withSnapshot(ctx, exec, ({ snap }) => {
    const entry = archiveEntry(snap, payload?.id)
    return { archived: { id: entry.id, title: entry.title, status: entry.status } }
  }).result

  const shell = (payload, exec) => withSnapshot(ctx, exec, ({ snap, cfg, ws }) => ({
    shelf: renderShelf(snap, cfg.shelfMaxItems, ws.title),
    total: snap.entries.length,
  }), true).result

  const tool = (name, description, parameters, run) => defineTool({
    name, description, parameters,
    output: { schema: { type: 'string' }, render: (_args, value) => textResult(value) },
    async execute(args, exec) {
      try { return json(await run(args ?? {}, exec)) }
      catch (err) { return json({ error: String(err?.message ?? err) }) }
    },
  })

  ctx.tools.register(tool(
    'memory_query',
    '检索记忆书架：按关键词/日期/类别/状态找条目，返回 top 几条（标题+片段+来源 seq），不返回全文。只在本工作区内检索。',
    {
      keyword: { type: 'string', description: '关键词或主题词' },
      date: { type: 'string', description: '日期 YYYY-MM-DD，可选' },
      category: { type: 'string', description: `类别：${CATEGORIES.join(' / ')}` },
      status: { type: 'string', description: '悬着 / 已归档' },
      limit: { type: 'number', description: '返回条数，默认 5，最多 20' },
    },
    query,
  ))

  ctx.tools.register(tool(
    'memory_write',
    '记一条记忆：一条一事，只记可核验的事与话。标题、类别、关联词、正文由你给；日期、来源 seq、归属由插件自动记。不记情绪、不给人下判断。',
    {
      title: { type: 'string', description: '十几个字，说清谁/什么事/什么状态' },
      category: { type: 'string', description: `类别：${CATEGORIES.join(' / ')}` },
      keywords: { type: 'string', description: '关联词/主题词，逗号分隔' },
      body: { type: 'string', description: '原话或事实，可核验；不写情绪判断' },
    },
    write,
  ))

  ctx.tools.register(tool(
    'memory_edit',
    '改一条已有记忆（标题/正文/类别/关联词/状态）。改动留痕，旧值进 history，来源 seq 不丢。不提供删除。',
    {
      id: { type: 'string', description: '条目 id' },
      title: { type: 'string', description: '新标题，可选' },
      category: { type: 'string', description: '新类别，可选' },
      keywords: { type: 'string', description: '新关联词，可选' },
      body: { type: 'string', description: '新正文，可选' },
      status: { type: 'string', description: '悬着 / 已归档，可选' },
    },
    edit,
  ))

  ctx.tools.register(tool(
    'memory_archive',
    '把一条记忆归档（销账）：状态从悬着改为已归档，条目不删、可翻、可恢复。用于「未了结」了结时。',
    { id: { type: 'string', description: '条目 id' } },
    archive,
  ))

  // 书架常驻：照 dsh-time-context，挂在 decision.messages 末尾（热尾块），每轮 step 1 一次。
  ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
    const decision = await next()
    if (decision?.kind === 'reject' || signal?.aborted) return decision
    const cfg = state.get()
    // 会话切换自动对齐：当前会话一变就把 view 重置到新会话的工作区，避免新会话写进旧区
    try {
      const sess = agent?.session
      const sid = String(sess?.id ?? '')
      if (sid && sid !== cfg.lastSessionId) {
        const ws = resolveWorkspace(ctx, sess)
        state.patch({ lastSessionId: sid, viewWorkspaceId: ws.id })
        cfg.viewWorkspaceId = ws.id
        logger.info?.(`[workspace-memory] 会话切换 → 工作区自动对齐：${ws.title}`)
      }
    } catch (err) {
      logger.warn?.(`[workspace-memory] 会话切换对齐跳过：${err?.message ?? err}`)
    }
    if (!cfg.enabled || !cfg.shelfEnabled || Number(step) !== 1) return decision
    let shelf = ''
    try {
      const out = shell({}, { agent })
      shelf = out.shelf
    } catch (err) {
      logger.warn?.(`[workspace-memory] 书架跳过：${err?.message ?? err}`)
    }
    if (!shelf) return decision
    return {
      ...decision,
      messages: [...decision.messages, createUserMessage({
        content: [{ type: 'text', text: shelf }],
        source: { kind: 'workspace-memory', form: 'snapshot', sections: [{ name: 'memory-shelf', text: shelf }] },
      })],
    }
  })

  // 压缩锚：只读观察，不 append 事件，避开 append reenter。
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'compaction/summary') return
    try {
      const out = onCompactionSummary(ctx, session, event)
      if (out?.added) logger.info?.(`[workspace-memory] 压缩锚并入 ${out.added} 个 shadowed seq`)
    } catch (err) {
      logger.warn?.(`[workspace-memory] 压缩锚跳过：${err?.message ?? err}`)
    }
  })

  // 设置页 API：沿用 v0.5 的 webServer prefix + loopback/Origin 校验。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], scoped => {
      const server = scoped.webServer
      if (!server || typeof server.register !== 'function') return
      const handler = createSettingsApi({
        state: state.get,
        patch: state.patch,
        resolve: session => resolveWorkspace(ctx, session),
        // 管理台才能看到全部工作区；工具与书架不碰这个列表
        listWorkspaces: () => {
          const registry = serviceOf(ctx, 'workspaceRegistry')
          const list = typeof registry?.list === 'function' ? registry.list() : []
          return (Array.isArray(list) ? list : [])
            .filter(w => w && w.id)
            .map(w => ({ id: String(w.id), title: String(w.title ?? w.id) }))
        },
        currentSession: () => ctx.sessions?.list?.() ?? [],
        connection: () => ctx.get?.('connection'),
      })
      scoped.effect?.(() => server.register({ kind: 'prefix', path: API_PREFIX, handler }), 'workspace-memory: settings api')
      logger.info?.(`[workspace-memory] settings API mounted at ${API_PREFIX}`)
    })
  }

  try {
    const boot = reportBoot(ctx)
    console.log(`[workspace-memory] 已注册 4 工具 + 书架 + 压缩锚 (workspaceRegistry=${boot.workspaceRegistry}, sessionProjections=${boot.sessionProjections})`)
  } catch (err) {
    console.error(`[workspace-memory] 启动自检写入失败：${err?.stack ?? err}`)
  }
}

export { workspaceDir, getEntry, queryEntries, renderShelf }
