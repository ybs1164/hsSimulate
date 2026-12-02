// The sidebar's library under the code editor: what can go into the code —
// values, this program's functions / constructors / classes, and the
// standard library — each a row that is dragged onto a slot or a block of
// the graph (sourceGraphView.js fills or wraps with it) or clicked to write
// it at the editor's cursor. Items are Haskell text with holes `_` for the
// arguments still to come (`map _ _`).
import { moduleExports, PRELUDE_SOURCE } from './hsPrelude.js'
import { builtinSchemes } from './builtinSchemes.js'
import { showHsScheme } from './hsCheck.js'
import { applicationText, splitArrows } from './sourceEdit.js'

export const ITEM_TYPE = 'application/x-hs-item'

/** Literal shapes: written as Haskell, they become the graph's literal blocks. */
export const VALUE_ITEMS = [
  { glyph: '#', label: '수', detail: 'Int · Double …', text: '0' },
  { glyph: 'Aa', label: '문자열', detail: 'String = [Char]', text: '""' },
  { glyph: 'c', label: 'Char', detail: "'a'", text: "'a'" },
  { glyph: '◉', label: 'Bool', detail: 'True · False', text: 'True' },
  { glyph: '[ ]', label: '리스트', detail: '[a, b, c]', text: '[_]' },
  { glyph: '( )', label: '튜플', detail: '(a, b)', text: '(_, _)' },
  { glyph: 'λ', label: '람다', detail: '\\x -> … (이름 없는 함수)', text: '\\x -> _' },
  { glyph: '?', label: 'if', detail: 'if c then a else b', text: 'if _ then _ else _' },
  { glyph: '|', label: 'case', detail: 'case x of …', text: 'case _ of\n  _ -> _' },
]

const SHOWN_MODULES = ['Prelude', 'Data.List', 'Data.Char', 'Data.Maybe', 'Control.Monad', 'System.IO', 'Text.Read', 'System.Random', 'Game']
const arityOf = (type) => (type ? splitArrows(type).pieces.length - 1 : 0)
const operator = (name) => !/^[A-Za-z_]/.test(name)

let catalog = null
/** The standard library by module: [{ module, items: [{ label, detail, text }] }]. */
export function standardCatalog() {
  if (catalog) return catalog
  const sourceSigs = new Map([...PRELUDE_SOURCE.matchAll(/^([a-zA-Z_][\w']*) :: (.+)$/gm)].map((m) => [m[1], m[2]]))
  catalog = SHOWN_MODULES.map((module) => {
    const items = []
    let exports
    try { exports = moduleExports(module) } catch { return null }
    for (const [name, info] of exports) {
      if (name.startsWith('(') && name !== '()' || name === '[]' || name === ':') continue
      let type = ''
      const scheme = info.builtin ? builtinSchemes[info.builtin] : null
      if (scheme) type = showHsScheme(scheme.preds, scheme.type)
      else if (info.source) type = sourceSigs.get(info.source) || ''
      const arity = info.con ? info.arity : arityOf(type)
      items.push({ label: operator(name) ? `(${name})` : name, detail: type, text: applicationText(name, arity), module })
    }
    if (!items.length) return null
    items.sort((a, b) => a.label.localeCompare(b.label))
    return { module, items }
  }).filter(Boolean)
  return catalog
}

/** This program's own items: its functions, constructors and classes. */
export function programItems(doc, moduleName) {
  if (!doc) return { functions: [], types: [], classes: [] }
  const functions = doc.functions.filter((fn) => !moduleName || fn.moduleName === moduleName).map((fn) => ({
    id: fn.id, label: fn.name, detail: fn.signature, text: applicationText(fn.name, arityOf(fn.signature)),
  }))
  const types = Object.values(doc.types || {}).map((t) => ({
    name: t.name, detail: t.source,
    constructors: t.constructors.map((c) => ({ label: c.name, detail: c.fields.map((f) => (f.name ? `${f.name} :: ` : '') + typeShown(f.type)).join(' · '), text: applicationText(c.name, c.fields.length) })),
  }))
  const classes = Object.values(doc.classes || {}).map((c) => ({
    name: c.name, detail: `class ${c.name} ${c.param}`,
    methods: c.methods.map((m) => ({ label: m.name, detail: m.sig, text: applicationText(m.name, arityOf(m.sig)) })),
  }))
  return { functions, types, classes }
}
function typeShown(t) {
  if (!t) return '?'
  if (t.kind === 'con') return t.name
  if (t.kind === 'var') return t.name
  if (t.kind === 'fun') return `(${typeShown(t.from)} -> ${typeShown(t.to)})`
  if (t.kind === 'app') return `(${typeShown(t.fn)} ${typeShown(t.arg)})`
  return '?'
}

/** A new declaration's text, appended to the code by the sidebar's + buttons. */
export const DECLARATION_TEMPLATES = {
  type: (name) => `data ${name} = ${name} Int\n  deriving (Show, Eq)\n`,
  class: (name) => `class ${name} a where\n  describe :: a -> String\n`,
}

/**
 * Build the library into `root`. `actions`:
 * insert(text) · open(functionId) · addFunction(name) · addDeclaration(kind, name) · select(item)
 */
export function createLibrary(root, actions) {
  root.className = 'code-library'
  root.innerHTML = `<div class="search code-library-search"><span>⌕</span><input id="code-library-search" aria-label="라이브러리 검색" placeholder="함수·값 검색" autocomplete="off" spellcheck="false" /><kbd>${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd></div>
    <div class="code-library-sections"></div>`
  const search = root.querySelector('input'), sections = root.querySelector('.code-library-sections')
  const open = new Map([['값', true], ['이 코드의 함수', true]])
  let state = { doc: null, moduleName: null }

  function row(item, { onClick, glyph = 'ƒ', kind = 'call' } = {}) {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'library-item code-library-item'
    button.draggable = true
    button.title = `${item.text}${item.detail ? `  ::  ${item.detail}` : ''}\n끌어서 그래프의 슬롯이나 블록에 놓거나, 눌러서 편집기에 넣어요.`
    const icon = document.createElement('span'); icon.className = 'lib-icon code-library-glyph'; icon.dataset.kind = kind; icon.textContent = glyph
    const text = document.createElement('span')
    const name = document.createElement('b'); name.textContent = item.label
    const detail = document.createElement('small'); detail.textContent = item.detail || item.text
    text.append(name, detail)
    button.append(icon, text)
    button.addEventListener('dragstart', (event) => {
      event.dataTransfer.setData(ITEM_TYPE, JSON.stringify({ text: item.text }))
      event.dataTransfer.setData('text/plain', item.text)
      event.dataTransfer.effectAllowed = 'copy'
    })
    button.onclick = () => (onClick ? onClick(item) : actions.insert(item.text))
    return button
  }
  function section(title, children, { add } = {}) {
    const details = document.createElement('details')
    details.className = 'library-section code-library-section'
    details.open = open.get(title) ?? false
    details.addEventListener('toggle', () => { if (!search.value) open.set(title, details.open) })
    const summary = document.createElement('summary')
    summary.textContent = title
    details.append(summary)
    if (add) details.append(add)
    details.append(...children)
    return details
  }
  // `+ 함수` / `+ 타입` / `+ 클래스`: a name, then Enter.
  function adder(placeholder, label, onAdd) {
    const form = document.createElement('form')
    form.className = 'code-library-add'
    const field = document.createElement('input'); field.placeholder = placeholder; field.setAttribute('aria-label', label); field.autocomplete = 'off'; field.spellcheck = false
    const button = document.createElement('button'); button.type = 'submit'; button.className = 'tool-button'; button.textContent = '+'
    button.title = label
    form.append(field, button)
    form.onsubmit = (event) => { event.preventDefault(); if (field.value.trim() && onAdd(field.value.trim()) !== false) field.value = '' }
    return form
  }
  const matches = (item) => {
    const q = search.value.trim().toLowerCase()
    return !q || item.label.toLowerCase().includes(q) || (item.detail || '').toLowerCase().includes(q)
  }

  function render() {
    const q = search.value.trim()
    const { functions, types, classes } = programItems(state.doc, state.moduleName)
    const out = []
    const values = VALUE_ITEMS.filter(matches).map((item) => row(item, { glyph: item.glyph, kind: 'value' }))
    if (values.length) out.push(section('값', values))
    const own = functions.filter(matches).map((item) => {
      const button = row(item, { onClick: () => actions.open(item.id) })
      button.title = `${item.label} :: ${item.detail}\n눌러서 그래프를 열고, 끌어서 호출을 넣어요.`
      return button
    })
    out.push(section('이 코드의 함수', own, { add: adder('새 함수 이름', '함수 추가', actions.addFunction) }))
    const typeRows = types.flatMap((t) => t.constructors.filter((c) => matches(c) || matches({ label: t.name })).map((c) => row({ ...c, detail: `${t.name}${c.detail ? ' · ' + c.detail : ''}` }, { glyph: 'C', kind: 'constructor' })))
    out.push(section('타입 · 생성자', typeRows, { add: adder('새 타입 이름', '타입 선언 추가', (name) => actions.addDeclaration('type', name)) }))
    const classRows = classes.flatMap((c) => c.methods.filter((m) => matches(m) || matches({ label: c.name })).map((m) => row({ ...m, detail: `${c.name} · ${m.detail}` }, { glyph: 'ƒ' })))
    out.push(section('클래스 · 메서드', classRows, { add: adder('새 클래스 이름', '클래스 선언 추가', (name) => actions.addDeclaration('class', name)) }))
    for (const group of standardCatalog()) {
      const items = group.items.filter(matches)
      if (q && !items.length) continue
      const shown = q ? items.slice(0, 60) : items
      const details = section(group.module === 'Prelude' ? 'Prelude 함수' : group.module, [])
      // Long lists are built when opened.
      const fill = () => { if (details.childElementCount === 1) details.append(...shown.map((item) => row(item, { glyph: /^[A-Z]/.test(item.label) ? 'C' : 'ƒ', kind: /^[A-Z]/.test(item.label) ? 'constructor' : 'call' }))) }
      if (q) { details.open = true; fill() } else details.addEventListener('toggle', fill)
      if (details.open) fill()
      out.push(details)
    }
    if (q) out.forEach((d) => { if (d.querySelector('.code-library-item')) d.open = true })
    sections.replaceChildren(...out)
  }
  search.addEventListener('input', render)
  search.addEventListener('keydown', (event) => { if (event.key === 'Escape') { search.value = ''; render() } })
  window.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); search.focus(); search.select() }
  })
  render()
  return {
    root,
    update(doc, moduleName) {
      if (doc === state.doc && moduleName === state.moduleName) return
      state = { doc, moduleName }
      render()
    },
  }
}
