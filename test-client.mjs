/**
 * 浏览器半身回归：用 stub 执行 client.js bundle，验证 settings.section 注册与卡片渲染。
 */
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const code = readFileSync(new URL('./client.js', import.meta.url), 'utf8')
let spec
const sandbox = {
  window: { __ModuleLoader__: { load: s => { spec = s } } },
  document: { baseURI: 'http://127.0.0.1:3080/' },
  console, setTimeout, clearTimeout, AbortController,
}
vm.runInNewContext(code, sandbox, { filename: 'client.js' })

let failed = 0
const ok = (cond, msg) => { if (cond) console.log('ok  - ' + msg); else { console.error('FAIL: ' + msg); failed++ } }

ok(spec?.id === 'dsh-workspace-memory', 'ModuleLoader id 正确')
const React = {
  createElement: (tag, props, ...children) => ({ tag, props, children }),
  useState: init => [typeof init === 'function' ? init() : init, () => {}],
  useEffect: () => {},
  useCallback: fn => fn,
}
const requireStub = name => name === 'react' ? React : (() => { throw new Error('unexpected require: ' + name) })()
const mod = spec.factory(requireStub)
ok(mod.name === 'workspace-memory', '插件名与 host 半身一致')
ok(JSON.stringify(mod.inject) === JSON.stringify(['slots', 'locale']), 'inject 为 slots + locale')
ok(mod.__test.API === '/api/workspace-memory', 'API 相对 baseURI 解析正确')
ok(mod.__test.DICT.zh.nav === '记忆书架' && mod.__test.DICT.en.nav === 'Memory Shelf', '中英文案齐全')
ok(typeof mod.apply === 'function', '导出 apply')

let registered
const ctx = {
  locale: { bind: () => k => k, register: () => () => {} },
  effect: fn => fn(),
  slots: {
    inject: (name, fn) => { ok(name === 'settings.section', '挂载 settings.section slot'); return fn() },
    register: (meta, render) => { registered = { ...meta, render }; return () => {} },
  },
}
mod.apply(ctx)
ok(registered?.name === 'settings.section', '注册的是 settings.section')
ok(registered?.id === 'workspace-memory', 'section id 正确')
ok(registered?.order === 37, '排在思考剔除(36)之后')
ok(registered?.locale === mod.__test.NS, 'locale namespace 正确')
ok(typeof registered?.render === 'function', '提供渲染函数')

const element = registered.render({})
ok(typeof element?.tag === 'function', 'render 返回 View 组件元素')
const tree = element.tag({})
ok(tree?.tag === 'div', '渲染出卡片根节点')
const flat = JSON.stringify(tree)
ok(flat.includes('title') && flat.includes('loading'), '未取到状态时渲染标题与读取中提示')
ok(typeof mod.__test.makeSection === 'function', 'makeSection 可测')

console.log(failed === 0 ? '\n=== client 全绿 ===' : `\n=== ${failed} 处失败 ===`)
process.exitCode = failed === 0 ? 0 : 1
