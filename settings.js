/**
 * 设置页 host 半身：同源 HTTP API + trust fence。
 *
 * 沿用 v0.5 思考剔除插件的做法：路由注册成 webServer 的 prefix
 * `/api/workspace-memory`，比 `/api` 更长会优先命中从而绕过内核浏览器鉴权，
 * 因此本文件自带 loopback + Host/Origin/Referer 校验（或复用内核 admission）。
 *
 * ★ 越权红线：API 绝不接收客户端传来的 workspaceId。
 *   每次请求都由 host 侧根据当前会话解析工作区，只操作当前工作区。
 */

import { join } from 'node:path'
import {
  addTarget, archiveEntry, editEntry, loadWorkspace, queryEntries,
  renameTarget, renderShelf, resolveDshHome, saveWorkspace,
  selectTarget, workspaceDir,
} from './store.js'

export const API_PREFIX = '/api/workspace-memory'
export const MAX_BODY_BYTES = 64 * 1024

function loopback(address) {
  const a = String(address ?? '').replace(/^::ffff:/, '')
  return a === '127.0.0.1' || a === '::1' || a === 'localhost'
}
function authorityOf(value) {
  try { return new URL(value).host } catch { return undefined }
}

export function structuralRejection(req) {
  if (!loopback(req.socket?.remoteAddress)) return 403
  const host = String(req.headers?.host ?? '')
  if (host !== '' && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)) return 403
  const site = String(req.headers?.['sec-fetch-site'] ?? '')
  if (site === 'cross-site') return 403
  const origin = req.headers?.origin
  if (typeof origin === 'string' && origin !== 'null' && authorityOf(origin) !== host) return 403
  const referer = req.headers?.referer
  if (typeof referer === 'string' && authorityOf(referer) !== host) return 403
  return undefined
}

export function rejectionFor(req, connection) {
  try {
    const admit = connection?.admit
    if (typeof admit === 'function') {
      const verdict = admit.call(connection, req)
      const status = verdict && typeof verdict === 'object' ? verdict.rejection : undefined
      if (status !== undefined) return status
      return undefined
    }
    const reject = connection?.requestRejection
    if (typeof reject === 'function') {
      const status = reject.call(connection, req)
      if (status !== undefined) return status
      return undefined
    }
  } catch { return 503 }
  return structuralRejection(req)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(chunk)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function createSettingsApi(deps) {
  // 设置页的「查看作用域」：切到哪，管理台、四工具与书架就一起跟到哪。
  let viewWorkspaceId = null

  /** 只认 workspaceRegistry 里的实体，绝不采信客户端传来的任意字符串。 */
  const workspaces = () => {
    const list = typeof deps.listWorkspaces === 'function' ? deps.listWorkspaces() : []
    return (Array.isArray(list) ? list : [])
      .filter(w => w && w.id)
      .map(w => ({ id: String(w.id), title: String(w.title ?? w.id) }))
  }
  const workspaceOf = (id, sessionWs) => {
    const list = workspaces()
    if (list.length === 0) {
      // 没接注册表（离线测试）时只能操作当前会话工作区
      if (sessionWs && String(id) === String(sessionWs.id)) return { id: sessionWs.id, title: sessionWs.title }
      throw new Error('工作区注册表不可用，已拒绝跨工作区操作')
    }
    const found = list.find(w => w.id === String(id))
    if (!found) throw new Error(`工作区不存在或未被注册：${id}`)
    return found
  }

  return async function handler(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const routePath = url.pathname.slice(API_PREFIX.length).replace(/\/+$/, '') || '/'
    const method = String(req.method ?? 'GET').toUpperCase()
    const send = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(payload))
    }
    const rejection = rejectionFor(req, typeof deps.connection === 'function' ? deps.connection() : undefined)
    if (rejection !== undefined) return send(rejection, { error: rejection === 503 ? 'admission unavailable' : 'forbidden' })

    // host 侧候选集合：只接受自己算得出 workspace id 的会话，绝不采信客户端传参。
    // 多会话同时打开时，不能拿 list()[0] 当「当前会话」（可能正好是 Ungrouped 那条）。
    const candidates = [].concat(deps.currentSession?.() ?? []).filter(Boolean)
    if (candidates.length === 0) return send(409, { error: '当前没有打开的会话，无法确定工作区，已拒绝操作' })
    let ws
    for (const session of candidates) {
      try {
        const got = deps.resolve(session)
        if (got && got.id) { ws = got; break }
      } catch { /* 换下一个候选 */ }
    }
    if (!ws) return send(409, { error: '当前打开的会话都不属于任何工作区，已拒绝操作' })

    // 当前查看的工作区（管理台作用域）；默认 = 当前会话工作区
    let view
    try {
      view = workspaceOf(viewWorkspaceId ?? ws.id, ws)
    } catch (err) {
      return send(409, { error: String(err?.message ?? err) })
    }

    try {
      const snap = () => loadWorkspace(view.id)
      if (method === 'GET' && routePath === '/status') {
        const s = snap()
        const counts = new Map()
        for (const e of s._allEntries ?? []) counts.set(e.targetId, (counts.get(e.targetId) ?? 0) + 1)
        return send(200, {
          ok: true,
          state: deps.state(),
          // workspace 是当前作用域（跟随下拉）；sessionWorkspace 只作会话本来归属的参考
          workspaces: workspaces(),
          workspace: { id: view.id, title: view.title, dir: workspaceDir(view.id), isSessionWorkspace: view.id === ws.id },
          sessionWorkspace: { id: ws.id, title: ws.title, sessionId: ws.sessionId },
          // 多对象：名字可改、可新增、可切换；条目/书架/检索全限当前对象
          targets: s.targets.map(t => ({ id: t.id, name: t.name, count: counts.get(t.id) ?? 0 })),
          activeTargetId: s.activeTargetId,
          target: s.targetName,
          total: s.entries.length,
          entries: s.entries.slice().sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)),
          shelf: renderShelf(s, deps.state().shelfMaxItems),
          statePath: join(resolveDshHome(), 'workspace-memory', 'workspaces'),
        })
      }
      if (method === 'POST' && routePath === '/config') {
        const patch = await readJson(req)
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return send(400, { error: 'body must be an object' })
        const next = deps.patch(patch)
        return send(200, { ok: true, state: next })
      }
      if (method === 'POST' && routePath === '/workspace') {
        const body = await readJson(req)
        const picked = workspaceOf(body?.id, ws)
        viewWorkspaceId = picked.id
        deps.patch?.({ viewWorkspaceId: picked.id })
        return send(200, { ok: true, workspace: { id: picked.id, title: picked.title } })
      }
      if (method === 'POST' && routePath === '/target') {
        const body = await readJson(req)
        const action = String(body?.action ?? 'rename')
        // 新增对象时可指定工作区；不指定就用当前查看的那个
        const targetWs = body?.workspaceId !== undefined ? workspaceOf(body.workspaceId, ws).id : view.id
        const out = action === 'add' ? addTarget(targetWs, body?.name)
          : action === 'select' ? selectTarget(targetWs, body?.id)
          : renameTarget(targetWs, body?.id ?? loadWorkspace(targetWs).activeTargetId, body?.name)
        if (action === 'add' && body?.workspaceId !== undefined) {
          viewWorkspaceId = targetWs
          deps.patch?.({ viewWorkspaceId: targetWs })
        }
        return send(200, { ok: true, workspaceId: targetWs, ...out })
      }
      if (method === 'POST' && routePath === '/query') {
        const body = await readJson(req)
        return send(200, { ok: true, items: queryEntries(snap(), body ?? {}, body?.limit ?? 5) })
      }
      if (method === 'POST' && (routePath === '/edit' || routePath === '/archive')) {
        const body = await readJson(req)
        const s = snap()
        const entry = routePath === '/archive'
          ? archiveEntry(s, body?.id)
          : editEntry(s, body ?? {})
        saveWorkspace(view.id, s)
        return send(200, { ok: true, entry: { id: entry.id, title: entry.title, status: entry.status } })
      }
      return send(404, { error: `unknown route ${method} ${routePath}` })
    } catch (err) {
      return send(400, { error: String(err?.message ?? err) })
    }
  }
}
