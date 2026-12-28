/**
 * dsh-workspace-memory — 关系记忆存储层（纯 Node，可离线测试）
 *
 * 设计口径（12-28 定稿）：
 *  - 一条一事；只记「事」和「话」，不记情绪、不给人下判断。
 *  - 读 / 写 / 编辑 / 归档，不设删除；归档 = 状态流转，不抹掉。
 *  - 跟随对象由用户手填，一个工作区可有多个；对象之间硬隔离，不做跨工作区读写。
 *    对象用稳定 id，名字可改；条目带 targetId，模型不传这个参数。
 *  - 日期时间与来源 seq 由插件自动记，不交模型传参；标题/类别/关联词/正文由模型给。
 *  - 表格数据不进上下文，只有「书架」常驻（日期+标题+状态一行流）。
 *
 * 与 DSH 的关系：只用 <DSH_HOME>/workspace-memory/ 下自己的文件，
 * 不碰 append-only 会话日志、不改 surface。所有写入走 temp + rename。
 */

import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const DATA_DIR_NAME = 'workspace-memory'
export const CATEGORIES = ['称呼', '约定', '未了结']
export const STATUSES = ['悬着', '已归档']
export const MAX_ENTRIES = 2000
export const MAX_TEXT = 4000
export const MAX_SHELF_ITEMS = 40
export const MAX_TARGETS = 32
export const DEFAULT_TARGET_ID = 'default'

export function resolveDshHome() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return join(homedir(), '.dsh')
}

/** 条目日期按宿主本地时区取 YYYY-MM-DD，不用 UTC 日（东八区 00:00–08:00 会跨日）。 */
export function localDate(now = Date.now()) {
  const d = new Date(now)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 工作区 id 只作目录名用，hash 掉避免中文/盘符/路径注入。 */
export function workspaceKey(workspaceId) {
  const raw = String(workspaceId ?? '').trim()
  if (raw === '') throw new Error('workspace id is required')
  return createHash('sha256').update(raw).digest('hex').slice(0, 16)
}

export function workspaceDir(workspaceId, home = resolveDshHome()) {
  return join(home, DATA_DIR_NAME, 'workspaces', workspaceKey(workspaceId))
}

function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return fallback
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

function atomicWrite(file, value) {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  renameSync(tmp, file)
}

const text = (v, max = MAX_TEXT) => String(v ?? '').trim().slice(0, max)

function cleanKeywords(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,，、\s]+/) : []
  return [...new Set(list.map(v => text(v, 64)).filter(Boolean))].slice(0, 12)
}

function cleanSeqs(value) {
  const list = Array.isArray(value) ? value : []
  return [...new Set(list.filter(Number.isSafeInteger).filter(n => n >= 0))].slice(0, 32)
}

/** 条目一律经此收口，不信任模型传来的任何字段。 */
export function normalizeEntry(input, meta = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('entry must be an object')
  const title = text(input.title, 120)
  const body = text(input.body, MAX_TEXT)
  if (!title) throw new Error('title is required')
  if (!body) throw new Error('body is required')
  const category = CATEGORIES.includes(input.category) ? input.category : '约定'
  const now = Date.now()
  return {
    // id / 日期 / createdAt / 来源会话一律插件生成，模型传什么都不采信
    id: randomUUID(),
    date: localDate(now),
    title,
    category,
    keywords: cleanKeywords(input.keywords),
    body,
    sourceSeqs: cleanSeqs(input.sourceSeqs),
    sourceSessionId: text(meta.sourceSessionId, 80),
    // 归属对象由插件按当前激活对象写死，模型传 targetId 也不采信
    targetId: text(meta.targetId, 80),
    status: input.status === '已归档' ? '已归档' : '悬着',
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * 对象列表：兼容 0.1.0 的单个 meta.target 字符串。
 * 没有 targets 时内存里造一个 default 对象；只有写 meta 的操作才落盘。
 */
function targetsOf(meta) {
  const list = Array.isArray(meta.targets) ? meta.targets : []
  const clean = list
    .filter(t => t && typeof t === 'object' && t.id)
    .map(t => ({ id: text(t.id, 80), name: text(t.name, 80) || '未命名', createdAt: Number(t.createdAt) || 0 }))
    .slice(0, MAX_TARGETS)
  if (clean.length > 0) return clean
  return [{ id: DEFAULT_TARGET_ID, name: text(meta.target, 80) || '默认', createdAt: 0 }]
}

function writeMeta(workspaceId, home, targets, activeTargetId) {
  const dir = workspaceDir(workspaceId, home)
  atomicWrite(join(dir, 'meta.json'), {
    workspaceId: String(workspaceId),
    targets,
    activeTargetId,
    updatedAt: Date.now(),
  })
}

/** 只加载当前跟随对象的条目；_allEntries 是全量，回写时合并，别的对象的条目不丢。 */
export function loadWorkspace(workspaceId, home = resolveDshHome()) {
  const dir = workspaceDir(workspaceId, home)
  const meta = readJson(join(dir, 'meta.json'), {})
  const data = readJson(join(dir, 'entries.json'), { entries: [] })
  const all = (Array.isArray(data.entries) ? data.entries.filter(e => e && typeof e === 'object') : [])
    .map(e => ({ ...e, targetId: text(e.targetId, 80) || DEFAULT_TARGET_ID }))
  const targets = targetsOf(meta)
  const ids = new Set(targets.map(t => t.id))
  const activeTargetId = ids.has(String(meta.activeTargetId ?? ''))
    ? String(meta.activeTargetId)
    : targets[0].id
  const targetName = targets.find(t => t.id === activeTargetId)?.name ?? ''
  const shadowIndex = Array.isArray(data.shadowIndex) ? data.shadowIndex : []
  return {
    dir,
    workspaceId: String(workspaceId),
    targets,
    activeTargetId,
    targetName,
    // 兼容旧调用方读 .target
    target: targetName,
    entries: all.filter(e => e.targetId === activeTargetId),
    _allEntries: all,
    shadowIndex,
  }
}

export function saveWorkspace(workspaceId, snapshot, home = resolveDshHome()) {
  const dir = workspaceDir(workspaceId, home)
  const merged = new Map((snapshot._allEntries ?? []).map(e => [e.id, e]))
  // 无删除操作：归档只改状态，所以按 id 覆盖合并即可
  for (const e of snapshot.entries) merged.set(e.id, { ...e, targetId: snapshot.activeTargetId })
  atomicWrite(join(dir, 'entries.json'), {
    version: 2,
    entries: [...merged.values()],
    shadowIndex: Array.isArray(snapshot.shadowIndex) ? snapshot.shadowIndex : [],
  })
  return dir
}

/** 新增对象并切换过去；重名拒绝，避免两个对象长得一样分不清。 */
export function addTarget(workspaceId, name, home = resolveDshHome()) {
  const snap = loadWorkspace(workspaceId, home)
  const value = text(name, 80)
  if (!value) throw new Error('对象名不能为空')
  if (snap.targets.length >= MAX_TARGETS) throw new Error(`对象数量已达上限 ${MAX_TARGETS}`)
  if (snap.targets.some(t => t.name === value)) throw new Error(`已存在同名对象：${value}`)
  const id = randomUUID().slice(0, 8)
  const targets = [...snap.targets, { id, name: value, createdAt: Date.now() }]
  writeMeta(workspaceId, home, targets, id)
  return { targets, activeTargetId: id, name: value }
}

export function selectTarget(workspaceId, id, home = resolveDshHome()) {
  const snap = loadWorkspace(workspaceId, home)
  const found = snap.targets.find(t => t.id === String(id ?? ''))
  if (!found) throw new Error(`对象不存在：${id}`)
  writeMeta(workspaceId, home, snap.targets, found.id)
  return { targets: snap.targets, activeTargetId: found.id, name: found.name }
}

/** 改名不动 id，所以已落盘的条目不用迁移。 */
export function renameTarget(workspaceId, id, name, home = resolveDshHome()) {
  const snap = loadWorkspace(workspaceId, home)
  const found = snap.targets.find(t => t.id === String(id ?? ''))
  if (!found) throw new Error(`对象不存在：${id}`)
  const value = text(name, 80)
  if (!value) throw new Error('对象名不能为空')
  if (snap.targets.some(t => t.id !== found.id && t.name === value)) throw new Error(`已存在同名对象：${value}`)
  const targets = snap.targets.map(t => t.id === found.id ? { ...t, name: value } : t)
  writeMeta(workspaceId, home, targets, snap.activeTargetId)
  return { targets, activeTargetId: snap.activeTargetId, name: value }
}

/** 0.1.0 兼容口：设置（或改名）唯一那个 default 对象。 */
export function setTarget(workspaceId, target, home = resolveDshHome()) {
  const snap = loadWorkspace(workspaceId, home)
  const value = text(target, 80)
  const targets = snap.targets.map(t => t.id === DEFAULT_TARGET_ID ? { ...t, name: value || '默认' } : t)
  writeMeta(workspaceId, home, targets, DEFAULT_TARGET_ID)
  return value
}

export function getTarget(workspaceId, home = resolveDshHome()) {
  const meta = readJson(join(workspaceDir(workspaceId, home), 'meta.json'), {})
  if (Array.isArray(meta.targets) && meta.targets.length > 0) {
    const active = meta.targets.find(t => t.id === meta.activeTargetId) ?? meta.targets[0]
    return text(active.name, 80)
  }
  return text(meta.target, 80)
}

/** 读：关键词 / 日期 / 类别 / 状态，返回 top N，不返回全文堆。 */
export function queryEntries(snapshot, query = {}, limit = 5) {
  const q = String(query.keyword ?? query.query ?? '').trim().toLowerCase()
  const date = String(query.date ?? '').trim()
  const category = String(query.category ?? '').trim()
  const status = String(query.status ?? '').trim()
  const scoped = snapshot.entries.filter(e => {
    if (date && String(e.date ?? '').slice(0, 10) !== date) return false
    if (category && e.category !== category) return false
    if (status && e.status !== status) return false
    return true
  })
  const score = e => {
    if (!q) return 1
    const title = String(e.title ?? '').toLowerCase()
    const body = String(e.body ?? '').toLowerCase()
    const kw = (e.keywords ?? []).join(' ').toLowerCase()
    let n = 0
    if (title.includes(q)) n += 4
    if (kw.includes(q)) n += 2
    if (body.includes(q)) n += 1
    // 关键词逐字兜底：问法与原文撞不上时，靠主题词命中
    if (n === 0) for (const part of q.split(/\s+/).filter(Boolean)) {
      if (title.includes(part) || kw.includes(part) || body.includes(part)) n += 1
    }
    return n
  }
  return scoped
    .map(e => ({ e, s: score(e) }))
    .filter(row => row.s > 0)
    .sort((a, b) => b.s - a.s || (b.e.updatedAt ?? 0) - (a.e.updatedAt ?? 0))
    .slice(0, Math.max(1, Math.min(20, Number(limit) || 5)))
    .map(({ e }) => ({
      id: e.id,
      date: e.date,
      title: e.title,
      category: e.category,
      keywords: e.keywords ?? [],
      excerpt: String(e.body ?? '').slice(0, 240),
      sourceSeqs: e.sourceSeqs ?? [],
      sourceSessionId: e.sourceSessionId ?? '',
      status: e.status,
    }))
}

export function getEntry(snapshot, id) {
  return snapshot.entries.find(e => e.id === String(id ?? ''))
}

export function writeEntry(snapshot, input, meta = {}) {
  if (snapshot.entries.length >= MAX_ENTRIES) throw new Error(`entry limit reached (${MAX_ENTRIES})`)
  const entry = normalizeEntry(input, { ...meta, targetId: snapshot.activeTargetId })
  if (snapshot.entries.some(e => e.id === entry.id)) throw new Error('entry id already exists')
  snapshot.entries.push(entry)
  return entry
}

/** 编辑留痕：旧值进 history，来源 seq 不丢；归档同样走这里。 */
export function editEntry(snapshot, input = {}) {
  const id = String(input.id ?? '')
  const found = getEntry(snapshot, id)
  if (!found) throw new Error(`entry not found: ${id}`)
  const before = { ...found }
  const patch = {}
  if (input.title !== undefined) patch.title = text(input.title, 120)
  if (input.body !== undefined) patch.body = text(input.body, MAX_TEXT)
  if (input.category !== undefined && CATEGORIES.includes(input.category)) patch.category = input.category
  if (input.keywords !== undefined) patch.keywords = cleanKeywords(input.keywords)
  if (input.status !== undefined && (input.status === '悬着' || input.status === '已归档')) patch.status = input.status
  if (!patch.title && patch.title !== undefined) throw new Error('title must not be empty')
  if (!patch.body && patch.body !== undefined) throw new Error('body must not be empty')
  const next = { ...found, ...patch, updatedAt: Date.now() }
  const history = Array.isArray(found.history) ? found.history : []
  next.history = [...history.slice(-19), { at: found.updatedAt, ...(({ id: _id, history: _h, ...rest }) => rest)(before) }]
  snapshot.entries[snapshot.entries.indexOf(found)] = next
  return next
}

export function archiveEntry(snapshot, id) {
  return editEntry(snapshot, { id, status: '已归档' })
}

/** 书架：日期 + 标题 + 状态一行流，头部显式带工作区 › 对象，默认只要悬着的 + 少量归档。 */
export function renderShelf(snapshot, maxItems = MAX_SHELF_ITEMS, workspaceTitle = '') {
  const cap = Math.max(1, Math.min(MAX_SHELF_ITEMS, Number(maxItems) || MAX_SHELF_ITEMS))
  const rows = snapshot.entries
    .slice()
    .sort((a, b) => (a.status === '悬着' ? 0 : 1) - (b.status === '悬着' ? 0 : 1) || (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, cap)
  if (rows.length === 0) return '' // 空书架不注入，零上下文成本
  const head = workspaceTitle
    ? `记忆书架（${[workspaceTitle, snapshot.target].filter(Boolean).join(' › ')}）`
    : (snapshot.target ? `记忆书架（跟随对象：${snapshot.target}）` : '记忆书架')
  return [head, ...rows.map(e => `${e.date} | ${e.title} | ${e.status}`)].join('\n')
}

/** 会话记忆索引（压缩锚）：从 shadowedSeqs 增量并入，不收 reasoning。 */
export function indexShadowed(snapshot, payload = {}) {
  const seqs = cleanSeqs(payload.shadowedSeqs)
  if (seqs.length === 0) return { added: 0, total: 0 }
  const idx = Array.isArray(snapshot.shadowIndex) ? snapshot.shadowIndex : []
  const known = new Set(idx.map(row => row.seq))
  const added = seqs.filter(seq => !known.has(seq)).map(seq => ({
    seq,
    range: payload.shadowedRange ?? null,
    at: Date.now(),
  }))
  snapshot.shadowIndex = [...idx, ...added].slice(-20000)
  return { added: added.length, total: snapshot.shadowIndex.length }
}
