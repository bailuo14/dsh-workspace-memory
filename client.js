/**
 * dsh-workspace-memory — 浏览器半身（设置页表格外挂）
 *
 * 照 v0.5 的写法：手写 ModuleLoader bundle，无构建步骤，只依赖 shell 提供的 react。
 * 通过 settings.section 挂一个「记忆书架」条目，右侧是可看/可改/可归档的表格。
 * 数据走插件自己的同源 /api/workspace-memory/* 路由。
 * 颜色只用中性半透明灰 + inherit，深浅主题都能读。
 */
window.__ModuleLoader__.load({
  id: 'dsh-workspace-memory',
  factory: require => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { createElement: h, useState, useEffect, useCallback } = React

    const NS = 'settings.workspaceMemory'
    const inject = ['slots', 'locale']
    const API = (() => {
      try { return new URL('api/workspace-memory', document.baseURI).pathname } catch { return '/api/workspace-memory' }
    })()

    const DICT = {
      zh: {
        nav: '记忆书架', title: '记忆书架',
        desc: '只记可核验的事与话；一条一事，可改可归档，不做删除。一个工作区可有多个跟随对象，彼此不可见；绑定在当前工作区。',
        workspace: '当前工作区', workspaceSelect: '查看工作区',
        workspaceHint: '这里切换的只是设置页的管理作用域；工具与书架始终跟随会话所在的工作区，不会跟着切。',
        sessionWorkspace: '会话工作区', target: '跟随对象', current: '当前对象',
        addWorkspace: '对象归属',
        targetHint: '对象由你手填，可新增、改名、切换；切换后书架、检索、条目一览全跟着换，别的对象读不到。模型不传这个参数。',
        rename: '改名', add: '新增对象', addHint: '新对象名字', switchTo: '切到',
        save: '保存', saved: '已保存', failed: '失败', loading: '读取中…',
        unavailable: '拿不到后端状态，插件可能未加载或当前会话不属于任何工作区。',
        enabled: '启用', shelf: '书架常驻', shelfItems: '书架条数',
        total: '条目', query: '检索', queryHint: '按关键词/主题词找；也支持类别与状态。',
        search: '查找', clear: '清空',
        table: '条目一览', noEntries: '还没有条目。模型调用 memory_write 后会落在这里。',
        date: '日期', name: '标题', category: '类别', keywords: '关联词', status: '状态', body: '正文', actions: '操作',
        edit: '改', archive: '归档', cancel: '取消',
        editHint: '改动留痕，旧值进 history；归档只是把「悬着」改成「已归档」，条目不删。',
        shelfTitle: '书架常驻内容（请求末尾热尾块）',
        cat0: '称呼', cat1: '约定', cat2: '未了结',
        st0: '悬着', st1: '已归档',
      },
      en: {
        nav: 'Memory Shelf', title: 'Memory Shelf',
        desc: 'One fact per entry; editable and archivable, never deleted. Multiple follow targets per workspace, isolated from each other.',
        workspace: 'Workspace', workspaceSelect: 'View workspace',
        workspaceHint: 'This only changes the settings scope; tools and shelf always follow the session workspace.',
        sessionWorkspace: 'Session workspace', target: 'Follow target', current: 'Current target',
        addWorkspace: 'Belongs to',
        targetHint: 'Add, rename or switch targets here. Shelf, query and entries all follow the active one; other targets stay invisible.',
        rename: 'Rename', add: 'Add target', addHint: 'New target name', switchTo: 'Switch',
        save: 'Save', saved: 'Saved', failed: 'Failed', loading: 'Loading…',
        unavailable: 'Backend unavailable, or current session has no workspace.',
        enabled: 'Enabled', shelf: 'Shelf', shelfItems: 'Shelf rows', total: 'Entries',
        query: 'Query', queryHint: 'Search by keyword or topic.', search: 'Search', clear: 'Clear',
        table: 'Entries', noEntries: 'No entries yet.',
        date: 'Date', name: 'Title', category: 'Category', keywords: 'Topics', status: 'Status', body: 'Body', actions: 'Actions',
        edit: 'Edit', archive: 'Archive', cancel: 'Cancel',
        shelfTitle: 'Shelf text (tail of request)',
        cat0: 'Name', cat1: 'Promise', cat2: 'Open loop', st0: 'Open', st1: 'Archived',
      },
    }

    const S = {
      card: { padding: '20px 24px', maxWidth: '1080px' },
      title: { fontSize: '20px', fontWeight: 600, margin: '0 0 8px' },
      hint: { fontSize: '12px', opacity: 0.7, lineHeight: 1.6, margin: '6px 0' },
      row: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', margin: '10px 0' },
      label: { fontSize: '13px', minWidth: '84px' },
      badge: { fontSize: '12px', padding: '3px 8px', borderRadius: '6px', border: '1px solid rgba(128,128,128,.3)' },
      meta: { fontSize: '12px', opacity: 0.6, wordBreak: 'break-all' },
      input: { fontSize: '13px', padding: '5px 8px', borderRadius: '6px', border: '1px solid rgba(128,128,128,.35)', background: 'transparent', color: 'inherit', minWidth: '180px' },
      area: { fontSize: '13px', padding: '6px 8px', borderRadius: '6px', border: '1px solid rgba(128,128,128,.35)', background: 'transparent', color: 'inherit', width: '100%', minHeight: '52px' },
      button: { fontSize: '12px', padding: '5px 12px', borderRadius: '6px', border: '1px solid rgba(128,128,128,.4)', background: 'rgba(128,128,128,.12)', color: 'inherit', cursor: 'pointer' },
      table: { width: '100%', borderCollapse: 'collapse', fontSize: '12px', marginTop: '8px' },
      th: { textAlign: 'left', padding: '6px 8px', borderBottom: '1px solid rgba(128,128,128,.3)', opacity: 0.75, whiteSpace: 'nowrap' },
      td: { padding: '6px 8px', borderBottom: '1px solid rgba(128,128,128,.15)', verticalAlign: 'top' },
      message: { fontSize: '12px', marginTop: '10px', opacity: 0.85 },
      pre: { fontSize: '11px', whiteSpace: 'pre-wrap', opacity: 0.75, background: 'rgba(128,128,128,.08)', padding: '10px', borderRadius: '6px' },
    }

    async function get(path) {
      const res = await fetch(`${API}${path}`, { credentials: 'same-origin' })
      if (!res.ok) throw new Error(`${res.status}`)
      return res.json()
    }
    async function post(path, body) {
      const res = await fetch(`${API}${path}`, {
        method: 'POST', credentials: 'same-origin',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.error ?? `${res.status}`)
      return data
    }

    function makeSection(ctx) {
      const t = ctx.locale.bind(NS)
      return function View() {
        const [status, setStatus] = useState(null)
        const [message, setMessage] = useState('')
        const [renameValue, setRenameValue] = useState('')
        const [newTargetName, setNewTargetName] = useState('')
        const [newTargetWorkspace, setNewTargetWorkspace] = useState('')
        const [q, setQ] = useState('')
        const [filter, setFilter] = useState({ status: '', category: '' })
        const [items, setItems] = useState(null)
        const [editing, setEditing] = useState(null)
        const [draft, setDraft] = useState({ title: '', body: '', keywords: '' })

        const reload = useCallback(async () => {
          try {
            const s = await get('/status')
            setStatus(s)
            setRenameValue(s.target ?? '')
            setItems(null)
            setMessage('')
          } catch (err) { setMessage(`${t('unavailable')} (${String(err?.message ?? err)})`) }
        }, [])

        useEffect(() => { reload() }, [reload])

        const saveConfig = async patch => {
          try { await post('/config', patch); setMessage(t('saved')); await reload() }
          catch (err) { setMessage(`${t('failed')}: ${String(err?.message ?? err)}`) }
        }
        const switchWorkspace = async id => {
          try { await post('/workspace', { id }); setNewTargetWorkspace(''); setMessage(t('saved')); await reload() }
          catch (err) { setMessage(`${t('failed')}: ${String(err?.message ?? err)}`) }
        }
        const targetAction = async (action, body) => {
          try { await post('/target', { action, ...body }); setMessage(t('saved')); await reload() }
          catch (err) { setMessage(`${t('failed')}: ${String(err?.message ?? err)}`) }
        }
        const runAction = async (path, body) => {
          try { await post(path, body); setMessage(t('saved')); await reload() }
          catch (err) { setMessage(`${t('failed')}: ${String(err?.message ?? err)}`) }
        }
        const doQuery = async () => {
          try {
            const r = await post('/query', { keyword: q, category: filter.category || undefined, status: filter.status || undefined, limit: 20 })
            setItems(r.items ?? [])
          } catch (err) { setMessage(`${t('failed')}: ${String(err?.message ?? err)}`) }
        }

        if (!status) return h('div', { style: S.card }, [h('h2', { style: S.title }, t('title')), h('div', { style: S.hint }, message || t('loading'))])

        const rows = items ?? status.entries ?? []
        const children = [
          h('h2', { style: S.title }, t('title')),
          h('div', { style: S.hint }, t('desc')),
          h('div', { style: S.row }, [
            h('span', { style: S.badge }, `${t('workspace')}: ${status.workspace?.title || status.workspace?.id || '—'}`),
            h('span', { style: S.badge }, `${t('target')}: ${status.target || '—'}`),
            h('span', { style: S.badge }, `${t('total')}: ${status.total}`),
            h('span', { style: S.badge }, `${t('enabled')}: ${status.state?.enabled ? '✓' : '×'}`),
            h('span', { style: S.badge }, `${t('shelf')}: ${status.state?.shelfEnabled ? '✓' : '×'}`),
          ]),
          h('div', { style: S.meta }, status.workspace?.dir ?? ''),
          // 工作区：设置页可切换管理作用域；工具与书架仍锁会话工作区
          h('div', { style: S.row }, [
            h('label', { style: S.label }, t('workspaceSelect')),
            h('select', {
              style: S.input, value: status.workspace?.id ?? '',
              onChange: e => switchWorkspace(String(e?.target?.value ?? '')),
            }, (status.workspaces ?? []).map(w => h('option', { key: w.id, value: w.id }, w.title))),
            h('span', { style: S.badge }, `${t('sessionWorkspace')}: ${status.sessionWorkspace?.title || '—'}`),
          ]),
          h('div', { style: S.hint }, t('workspaceHint')),
          // 跟随对象：可新增、可改名、可切换；每个对象之间硬隔离
          h('div', { style: S.row }, (status.targets ?? []).map(x =>
            h('button', {
              key: x.id,
              style: { ...S.button, ...(x.id === status.activeTargetId ? { background: 'rgba(128,128,128,.3)' } : {}) },
              onClick: () => targetAction('select', { id: x.id }),
              title: t('switchTo'),
            }, `${x.name} (${x.count ?? 0})`))),
          h('div', { style: S.row }, [
            h('label', { style: S.label }, t('current')),
            h('input', { style: S.input, value: renameValue, placeholder: t('target'), onChange: e => setRenameValue(String(e?.target?.value ?? '')) }),
            h('button', { style: S.button, onClick: () => targetAction('rename', { name: renameValue }) }, t('rename')),
          ]),
          h('div', { style: S.row }, [
            h('label', { style: S.label }, t('add')),
            h('input', { style: S.input, value: newTargetName, placeholder: t('addHint'), onChange: e => setNewTargetName(String(e?.target?.value ?? '')) }),
            h('label', { style: { ...S.label, minWidth: 'auto' } }, t('addWorkspace')),
            h('select', {
              style: { ...S.input, minWidth: '120px' }, value: newTargetWorkspace || status.workspace?.id || '',
              onChange: e => setNewTargetWorkspace(String(e?.target?.value ?? '')),
            }, (status.workspaces ?? []).map(w => h('option', { key: w.id, value: w.id }, w.title))),
            h('button', { style: S.button, onClick: async () => {
              if (!newTargetName.trim()) return
              await targetAction('add', { name: newTargetName, workspaceId: newTargetWorkspace || status.workspace?.id })
              setNewTargetName(''); setNewTargetWorkspace('')
            } }, t('add')),
          ]),
          h('div', { style: S.hint }, t('targetHint')),
          h('div', { style: S.row }, [
            h('label', { style: S.label }, t('enabled')),
            h('input', { type: 'checkbox', checked: status.state?.enabled === true, onChange: e => saveConfig({ enabled: Boolean(e?.target?.checked) }) }),
            h('label', { style: S.label }, t('shelf')),
            h('input', { type: 'checkbox', checked: status.state?.shelfEnabled === true, onChange: e => saveConfig({ shelfEnabled: Boolean(e?.target?.checked) }) }),
            h('label', { style: S.label }, t('shelfItems')),
            h('input', { type: 'number', min: 1, max: 40, style: { ...S.input, minWidth: '70px' }, value: status.state?.shelfMaxItems ?? 40, onChange: e => saveConfig({ shelfMaxItems: Number(e?.target?.value ?? 40) }) }),
          ]),
          h('div', { style: S.row }, [
            h('label', { style: S.label }, t('query')),
            h('input', { style: S.input, value: q, onChange: e => setQ(String(e?.target?.value ?? '')) }),
            h('select', { style: S.input, value: filter.category, onChange: e => setFilter({ ...filter, category: String(e?.target?.value ?? '') }) }, [
              h('option', { value: '' }, '—'), h('option', { value: '称呼' }, t('cat0')), h('option', { value: '约定' }, t('cat1')), h('option', { value: '未了结' }, t('cat2')),
            ]),
            h('select', { style: S.input, value: filter.status, onChange: e => setFilter({ ...filter, status: String(e?.target?.value ?? '') }) }, [
              h('option', { value: '' }, '—'), h('option', { value: '悬着' }, t('st0')), h('option', { value: '已归档' }, t('st1')),
            ]),
            h('button', { style: S.button, onClick: doQuery }, t('search')),
            h('button', { style: S.button, onClick: () => { setItems(null); setQ(''); setFilter({ status: '', category: '' }) } }, t('clear')),
          ]),
          h('div', { style: S.hint }, t('queryHint')),
          h('h3', { style: { ...S.title, fontSize: '15px', marginTop: '18px' } }, t('table')),
        ]

        if (rows.length === 0) children.push(h('div', { style: S.hint }, t('noEntries')))
        else children.push(h('table', { style: S.table }, [
          h('thead', null, h('tr', null, [t('date'), t('name'), t('category'), t('keywords'), t('status'), t('actions')].map((x, i) => h('th', { key: i, style: S.th }, x)))),
          h('tbody', null, rows.map(e => h('tr', { key: e.id }, [
            h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, e.date ?? ''),
            h('td', { style: S.td }, editing === e.id
              ? h('input', { style: { ...S.input, minWidth: '200px' }, value: draft.title, onChange: ev => setDraft({ ...draft, title: String(ev?.target?.value ?? '') }) })
              : e.title ?? ''),
            h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, e.category ?? ''),
            h('td', { style: S.td }, editing === e.id
              ? h('input', { style: { ...S.input, minWidth: '140px' }, value: draft.keywords, onChange: ev => setDraft({ ...draft, keywords: String(ev?.target?.value ?? '') }) })
              : (e.keywords ?? []).join(' · ')),
            h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, e.status ?? ''),
            h('td', { style: { ...S.td, whiteSpace: 'nowrap' } }, editing === e.id ? [
              h('button', { key: 'save', style: S.button, onClick: () => { runAction('/edit', { id: e.id, title: draft.title, body: draft.body, keywords: draft.keywords }); setEditing(null) } }, t('save')),
              ' ', h('button', { key: 'cancel', style: S.button, onClick: () => setEditing(null) }, t('cancel')),
            ] : [
              h('button', { key: 'edit', style: S.button, onClick: () => { setEditing(e.id); setDraft({ title: e.title ?? '', body: e.body ?? '', keywords: (e.keywords ?? []).join(',') }) } }, t('edit')),
              ' ', e.status !== '已归档' ? h('button', { key: 'arc', style: S.button, onClick: () => runAction('/archive', { id: e.id }) }, t('archive')) : null,
            ]),
          ]))),
        ]))
        if (editing) children.push(h('div', { style: { marginTop: '10px' } }, [
          h('div', { style: S.label }, t('body')),
          h('textarea', { style: S.area, value: draft.body, onChange: e => setDraft({ ...draft, body: String(e?.target?.value ?? '') }) }),
        ]))
        children.push(h('div', { style: S.hint }, t('editHint')))
        if (status.shelf) children.push(h('div', null, [
          h('div', { style: { ...S.label, marginTop: '16px' } }, t('shelfTitle')),
          h('pre', { style: S.pre }, status.shelf),
        ]))
        if (message) children.push(h('div', { style: S.message }, message))
        return h('div', { style: S.card }, children)
      }
    }

    function apply(ctx) {
      const t = ctx.locale.bind(NS)
      ctx.effect(() => ctx.locale.register(NS, { zh: DICT.zh, en: DICT.en }), 'workspace-memory: dictionaries')
      const View = makeSection(ctx)
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section',
        id: 'workspace-memory',
        order: 37,
        label: () => t('nav'),
        locale: NS,
      }, () => h(View)))
    }

    exports.apply = apply
    exports.inject = inject
    exports.name = 'workspace-memory'
    exports.__test = { makeSection, api: { get, post }, DICT, NS, API, S }
    return module.exports
  },
})
