import { type ComponentChild, options as preactOptions, h, render } from 'preact'

export interface RectLike {
  x: number
  y: number
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
  toJSON?: () => unknown
}

export interface MiniEventInit {
  bubbles?: boolean
  cancelable?: boolean
  key?: string
  keyCode?: number
  ctrlKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  altKey?: boolean
  repeat?: boolean
  isComposing?: boolean
  pointerType?: string
  clientX?: number
  clientY?: number
  touches?: Array<{ clientX: number; clientY: number }>
  changedTouches?: Array<{ clientX: number; clientY: number }>
  target?: MiniNode | null
}

export class MiniEvent {
  readonly type: string
  readonly bubbles: boolean
  readonly cancelable: boolean
  defaultPrevented = false
  propagationStopped = false
  target: MiniNode | null = null
  currentTarget: MiniNode | null = null
  readonly key: string
  readonly keyCode: number
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly repeat: boolean
  readonly isComposing: boolean
  readonly pointerType: string
  readonly clientX: number
  readonly clientY: number
  readonly touches: Array<{ clientX: number; clientY: number }>
  readonly changedTouches: Array<{ clientX: number; clientY: number }>
  newValue: string | null = null
  data: unknown = null

  constructor(type: string, init: MiniEventInit = {}) {
    this.type = type
    this.bubbles = Boolean(init.bubbles)
    this.cancelable = Boolean(init.cancelable)
    this.key = init.key ?? ''
    this.keyCode = init.keyCode ?? 0
    this.ctrlKey = Boolean(init.ctrlKey)
    this.metaKey = Boolean(init.metaKey)
    this.shiftKey = Boolean(init.shiftKey)
    this.altKey = Boolean(init.altKey)
    this.repeat = Boolean(init.repeat)
    this.isComposing = Boolean(init.isComposing)
    this.pointerType = init.pointerType ?? ''
    this.clientX = init.clientX ?? 0
    this.clientY = init.clientY ?? 0
    this.touches = init.touches ?? []
    this.changedTouches = init.changedTouches ?? []
    this.target = init.target ?? null
  }

  preventDefault(): void {
    if (this.cancelable) {
      this.defaultPrevented = true
    }
  }

  stopPropagation(): void {
    this.propagationStopped = true
  }
}

interface ListenerEntry {
  fn: EventListenerOrEventListenerObject
  capture: boolean
}

function invokeListener(entry: ListenerEntry, event: MiniEvent): void {
  if (typeof entry.fn === 'function') {
    entry.fn.call(event.currentTarget, event as unknown as Event)
  } else if (entry.fn && typeof entry.fn.handleEvent === 'function') {
    entry.fn.handleEvent(event as unknown as Event)
  }
}

function normalizeCapture(options?: boolean | AddEventListenerOptions | EventListenerOptions): boolean {
  if (typeof options === 'boolean') return options
  return Boolean(options?.capture)
}

export class MiniNode {
  readonly nodeType: number
  readonly nodeName: string
  ownerDocument: MiniDocument
  parentNode: MiniNode | null = null
  readonly childNodes: MiniNode[] = []
  private readonly listeners = new Map<string, ListenerEntry[]>()

  constructor(nodeType: number, nodeName: string, ownerDocument: MiniDocument) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }

  get parentElement(): MiniElement | null {
    return this.parentNode instanceof MiniElement ? this.parentNode : null
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null
  }

  get lastChild(): MiniNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  get nextSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[idx + 1] : null
  }

  get previousSibling(): MiniNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx > 0 ? this.parentNode.childNodes[idx - 1] : null
  }

  get isConnected(): boolean {
    if (this.nodeType === 9) return true
    let cur: MiniNode | null = this.parentNode
    while (cur) {
      if (cur === this.ownerDocument) {
        return true
      }
      cur = cur.parentNode
    }
    return false
  }

  contains(other: MiniNode | null | undefined): boolean {
    let cur: MiniNode | null | undefined = other
    while (cur) {
      if (cur === this) return true
      cur = cur.parentNode
    }
    return false
  }

  get textContent(): string {
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    for (const child of [...this.childNodes]) {
      this.removeChild(child)
    }
    if (value !== '') {
      this.appendChild(this.ownerDocument.createTextNode(String(value)))
    }
  }

  appendChild<T extends MiniNode>(child: T): T {
    return this.insertBefore(child, null)
  }

  insertBefore<T extends MiniNode>(newChild: T, refChild: MiniNode | null): T {
    if (newChild.nodeType === 11) {
      const fragmentChildren = [...newChild.childNodes]
      for (const fragChild of fragmentChildren) {
        this.insertBefore(fragChild, refChild)
      }
      return newChild
    }

    if (newChild.parentNode) {
      newChild.parentNode.removeChild(newChild)
    }

    const refIndex = refChild ? this.childNodes.indexOf(refChild) : -1
    if (refChild && refIndex === -1) {
      throw new Error('insertBefore reference node is not a child of this node')
    }
    if (refIndex >= 0) {
      this.childNodes.splice(refIndex, 0, newChild)
    } else {
      this.childNodes.push(newChild)
    }
    newChild.parentNode = this
    return newChild
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child)
    if (idx === -1) return child
    this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions,
  ): void {
    if (!listener) return
    const capture = normalizeCapture(options)
    const list = this.listeners.get(type) ?? []
    if (!list.some((item) => item.fn === listener && item.capture === capture)) {
      list.push({ fn: listener, capture })
      this.listeners.set(type, list)
    }
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | EventListenerOptions,
  ): void {
    if (!listener) return
    const capture = normalizeCapture(options)
    const list = this.listeners.get(type)
    if (!list) return
    const next = list.filter((item) => !(item.fn === listener && item.capture === capture))
    if (next.length > 0) this.listeners.set(type, next)
    else this.listeners.delete(type)
  }

  dispatchEvent(event: MiniEvent): boolean {
    if (!event.target) {
      event.target = this
    }
    const chain: MiniNode[] = [this]
    let cur: MiniNode | null = this.parentNode
    while (cur) {
      chain.push(cur)
      cur = cur.parentNode
    }
    if (!chain.includes(this.ownerDocument.windowTarget)) {
      chain.push(this.ownerDocument.windowTarget)
    }

    // Capture phase (outermost -> target)
    for (let i = chain.length - 1; i >= 1 && !event.propagationStopped; i--) {
      const node = chain[i]
      event.currentTarget = node
      const list = [...(node.listeners.get(event.type) ?? [])]
      for (const entry of list) {
        if (entry.capture) invokeListener(entry, event)
      }
    }

    // Target phase
    if (!event.propagationStopped) {
      event.currentTarget = this
      const list = [...(this.listeners.get(event.type) ?? [])]
      for (const entry of list) {
        invokeListener(entry, event)
      }
    }

    // Bubble phase (parent -> outermost)
    if (event.bubbles) {
      for (let i = 1; i < chain.length && !event.propagationStopped; i++) {
        const node = chain[i]
        event.currentTarget = node
        const list = [...(node.listeners.get(event.type) ?? [])]
        for (const entry of list) {
          if (!entry.capture) invokeListener(entry, event)
        }
      }
    }
    return !event.defaultPrevented
  }
}

export class MiniText extends MiniNode {
  private _text: string

  constructor(data: string, ownerDocument: MiniDocument) {
    super(3, '#text', ownerDocument)
    this._text = String(data)
  }

  get data(): string {
    return this._text
  }

  set data(value: string) {
    this._text = String(value)
  }

  get nodeValue(): string {
    return this._text
  }

  set nodeValue(value: string) {
    this._text = String(value)
  }

  override get textContent(): string {
    return this._text
  }

  override set textContent(value: string) {
    this._text = String(value)
  }
}

export class MiniComment extends MiniNode {
  data: string

  constructor(data: string, ownerDocument: MiniDocument) {
    super(8, '#comment', ownerDocument)
    this.data = data
  }

  override get textContent(): string {
    return ''
  }

  override set textContent(_value: string) {
    // Comments do not contribute to textContent
  }
}

export class MiniDocumentFragment extends MiniNode {
  constructor(ownerDocument: MiniDocument) {
    super(11, '#document-fragment', ownerDocument)
  }
}

function camelToKebab(name: string): string {
  return name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}

function kebabToCamel(name: string): string {
  return name.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
}

function splitSelectorOutsideParens(selector: string, sep: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i]
    if (quote) {
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === '(' || ch === '[') {
      depth += 1
    } else if (ch === ')' || ch === ']') {
      depth = Math.max(0, depth - 1)
    } else if (depth === 0 && ch === sep) {
      parts.push(selector.slice(start, i))
      start = i + 1
    }
  }
  parts.push(selector.slice(start))
  return parts.map((p) => p.trim()).filter(Boolean)
}

function matchesSimpleSelector(el: MiniElement, simple: string): boolean {
  let rest = simple.trim()
  if (!rest || rest === '*') return true

  // :not(...)
  const notMatches: string[] = []
  rest = rest.replace(/:not\(([^()]+)\)/g, (_, inner: string) => {
    notMatches.push(inner)
    return ''
  })
  for (const inner of notMatches) {
    if (matchesSimpleSelector(el, inner)) return false
  }

  // Attribute selectors [attr] or [attr="val"] or [attr='val'] or [attr=val]
  const attrRegex = /\[([^\]]+)\]/g
  let attrMatch: RegExpExecArray | null
  while ((attrMatch = attrRegex.exec(rest)) !== null) {
    const body = attrMatch[1].trim()
    const eqIdx = body.indexOf('=')
    if (eqIdx === -1) {
      if (!el.hasAttribute(body)) return false
    } else {
      const rawName = body.slice(0, eqIdx).trim()
      const operator = rawName[rawName.length - 1]
      if (operator === '^' || operator === '$' || operator === '*' || operator === '~' || operator === '|') {
        throw new Error(`miniDom does not support the "${operator}=" attribute selector operator: [${body}]`)
      }
      const attrName = rawName
      let expected = body.slice(eqIdx + 1).trim()
      if (
        (expected.startsWith('"') && expected.endsWith('"')) ||
        (expected.startsWith("'") && expected.endsWith("'"))
      ) {
        expected = expected.slice(1, -1)
      }
      if (el.getAttribute(attrName) !== expected) return false
    }
  }
  rest = rest.replace(/\[[^\]]+\]/g, '')

  // Class selectors (.foo)
  const classMatches = rest.match(/\.([A-Za-z0-9_-]+)/g) ?? []
  for (const cls of classMatches) {
    if (!el.classList.contains(cls.slice(1))) return false
  }
  rest = rest.replace(/\.[A-Za-z0-9_-]+/g, '')

  // ID selector (#bar)
  const idMatches = rest.match(/#([A-Za-z0-9_-]+)/g) ?? []
  for (const idPart of idMatches) {
    if (el.id !== idPart.slice(1)) return false
  }
  rest = rest.replace(/#[A-Za-z0-9_-]+/g, '')

  const tagPart = rest.trim()
  if (tagPart && tagPart !== '*' && el.localName !== tagPart.toLowerCase()) {
    return false
  }
  return true
}

function matchesSingleCompound(el: MiniElement, selector: string): boolean {
  const tokens = splitSelectorOutsideParens(selector, ' ')
  if (tokens.length === 0) return false
  if (!matchesSimpleSelector(el, tokens[tokens.length - 1])) return false
  let cur: MiniElement | null = el.parentElement
  for (let i = tokens.length - 2; i >= 0; i--) {
    const token = tokens[i]
    while (cur && !matchesSimpleSelector(cur, token)) {
      cur = cur.parentElement
    }
    if (!cur) return false
    cur = cur.parentElement
  }
  return true
}

function collectDescendants(root: MiniNode, out: MiniElement[]): void {
  for (const child of root.childNodes) {
    if (child instanceof MiniElement) {
      out.push(child)
      collectDescendants(child, out)
    }
  }
}

export type MiniStyle = {
  setProperty: (name: string, value: string | null) => void
  getPropertyValue: (name: string) => string
  removeProperty: (name: string) => string
  cssText: string
  overflow: string
  overflowX: string
  display: string
  visibility: string
  width: string
  [key: string]: unknown
}

export class MiniElement extends MiniNode {
  readonly tagName: string
  readonly localName: string
  readonly namespaceURI: string | null
  private readonly attrs = new Map<string, string>()
  private readonly styles = new Map<string, string>()
  private _value = ''
  private _checked = false
  private _disabled = false
  private _hidden = false
  scrollWidth = 0
  clientWidth = 0
  boundingRect: RectLike = { x: 0, y: 0, left: 0, top: 0, right: 120, bottom: 44, width: 120, height: 44 }
  onclick: unknown = null
  onchange: unknown = null
  oninput: unknown = null
  onkeydown: unknown = null
  onkeyup: unknown = null
  onkeypress: unknown = null
  onpointerdown: unknown = null
  onpointerup: unknown = null
  onpointermove: unknown = null
  onpointerleave: unknown = null
  onpointercancel: unknown = null
  ontouchstart: unknown = null
  ontouchmove: unknown = null
  ontouchend: unknown = null
  ontouchcancel: unknown = null
  onfocus: unknown = null
  onblur: unknown = null
  onsubmit: unknown = null
  onmousedown: unknown = null
  onmouseup: unknown = null
  onmouseenter: unknown = null
  onmouseleave: unknown = null
  oncontextmenu: unknown = null
  ondblclick: unknown = null
  onwheel: unknown = null
  onerror: unknown = null
  onload: unknown = null
  onscroll: unknown = null

  readonly style: MiniStyle
  readonly dataset: Record<string, string | undefined>
  readonly classList: {
    add: (...names: string[]) => void
    remove: (...names: string[]) => void
    toggle: (name: string, force?: boolean) => boolean
    contains: (name: string) => boolean
  }

  constructor(tagName: string, ownerDocument: MiniDocument, namespaceURI: string | null = null) {
    super(1, tagName.toUpperCase(), ownerDocument)
    this.tagName = tagName.toUpperCase()
    this.localName = tagName.toLowerCase()
    this.namespaceURI = namespaceURI

    const styleMap = this.styles
    const styleTarget = {
      setProperty: (name: string, value: string | null) => {
        if (value === null || value === undefined || value === '') {
          styleMap.delete(name)
        } else {
          styleMap.set(name, String(value))
        }
      },
      getPropertyValue: (name: string) => styleMap.get(name) ?? styleMap.get(camelToKebab(name)) ?? '',
      removeProperty: (name: string) => {
        const prev = styleMap.get(name) ?? ''
        styleMap.delete(name)
        return prev
      },
    }
    this.style = new Proxy(styleTarget, {
      get(target, prop: string) {
        if (prop === 'cssText') {
          return Array.from(styleMap.entries())
            .map(([k, v]) => `${k}: ${v}`)
            .join('; ')
        }
        if (prop in target) {
          return target[prop as keyof typeof target]
        }
        return styleMap.get(prop) ?? styleMap.get(camelToKebab(prop)) ?? ''
      },
      set(_target, prop: string, val: unknown) {
        if (prop === 'cssText') {
          styleMap.clear()
          for (const decl of String(val ?? '').split(';')) {
            const idx = decl.indexOf(':')
            if (idx > 0) {
              styleMap.set(decl.slice(0, idx).trim(), decl.slice(idx + 1).trim())
            }
          }
          return true
        }
        const key = prop.startsWith('--') ? prop : camelToKebab(prop)
        if (val === null || val === undefined || val === '') {
          styleMap.delete(key)
        } else {
          styleMap.set(key, String(val))
        }
        return true
      },
    }) as MiniStyle

    const attrsMap = this.attrs
    this.dataset = new Proxy<Record<string, string | undefined>>(
      {},
      {
        get(_target, prop: string) {
          return attrsMap.get(`data-${camelToKebab(prop)}`)
        },
        set(_target, prop: string, value: string | undefined) {
          const attrName = `data-${camelToKebab(prop)}`
          if (value === undefined) attrsMap.delete(attrName)
          else attrsMap.set(attrName, String(value))
          return true
        },
        deleteProperty(_target, prop: string) {
          attrsMap.delete(`data-${camelToKebab(prop)}`)
          return true
        },
        ownKeys() {
          return Array.from(attrsMap.keys())
            .filter((k) => k.startsWith('data-'))
            .map((k) => kebabToCamel(k.slice(5)))
        },
        getOwnPropertyDescriptor(_target, prop: string) {
          const key = `data-${camelToKebab(prop)}`
          if (!attrsMap.has(key)) return undefined
          return { enumerable: true, configurable: true, value: attrsMap.get(key) }
        },
      },
    )

    this.classList = {
      add: (...names: string[]) => {
        const set = new Set(this.className.split(/\s+/).filter(Boolean))
        for (const name of names) {
          if (name) set.add(name)
        }
        this.className = Array.from(set).join(' ')
      },
      remove: (...names: string[]) => {
        const drop = new Set(names)
        const next = this.className
          .split(/\s+/)
          .filter((n) => n && !drop.has(n))
          .join(' ')
        this.className = next
      },
      toggle: (name: string, force?: boolean) => {
        const has = this.classList.contains(name)
        const shouldAdd = force ?? !has
        if (shouldAdd) this.classList.add(name)
        else this.classList.remove(name)
        return shouldAdd
      },
      contains: (name: string) => this.className.split(/\s+/).includes(name),
    }
  }

  get id(): string {
    return this.attrs.get('id') ?? ''
  }

  set id(val: string) {
    this.setAttribute('id', val)
  }

  get className(): string {
    return this.attrs.get('class') ?? ''
  }

  set className(val: string) {
    if (!val) this.attrs.delete('class')
    else this.attrs.set('class', String(val))
  }

  get value(): string {
    return this._value
  }

  set value(val: string) {
    this._value = String(val ?? '')
  }

  get checked(): boolean {
    return this._checked
  }

  set checked(val: boolean) {
    this._checked = Boolean(val)
  }

  get disabled(): boolean {
    return this._disabled || this.attrs.has('disabled')
  }

  set disabled(val: boolean) {
    this._disabled = Boolean(val)
    if (this._disabled) this.attrs.set('disabled', '')
    else this.attrs.delete('disabled')
  }

  get hidden(): boolean {
    return this._hidden || this.attrs.has('hidden')
  }

  set hidden(val: boolean) {
    this._hidden = Boolean(val)
    if (this._hidden) this.attrs.set('hidden', '')
    else this.attrs.delete('hidden')
  }

  get tabIndex(): number {
    const raw = this.attrs.get('tabindex')
    if (raw === undefined) return -1
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : -1
  }

  set tabIndex(val: number) {
    this.attrs.set('tabindex', String(val))
  }

  get isContentEditable(): boolean {
    const val = this.attrs.get('contenteditable')
    return val === '' || val === 'true'
  }

  set isContentEditable(val: boolean) {
    if (val) this.attrs.set('contenteditable', 'true')
    else this.attrs.delete('contenteditable')
  }

  setAttribute(name: string, value: string): void {
    const lower = name.toLowerCase()
    const strVal = String(value)
    if (lower === 'disabled') {
      this._disabled = true
    } else if (lower === 'hidden') {
      this._hidden = true
    } else if (lower === 'checked') {
      this._checked = true
    } else if (lower === 'value') {
      this._value = strVal
    }
    this.attrs.set(lower, strVal)
  }

  getAttribute(name: string): string | null {
    const lower = name.toLowerCase()
    return this.attrs.get(lower) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name.toLowerCase())
  }

  getAttributeNames(): string[] {
    return Array.from(this.attrs.keys())
  }

  removeAttribute(name: string): void {
    const lower = name.toLowerCase()
    if (lower === 'disabled') this._disabled = false
    if (lower === 'hidden') this._hidden = false
    if (lower === 'checked') this._checked = false
    this.attrs.delete(lower)
  }

  matches(selector: string): boolean {
    return splitSelectorOutsideParens(selector, ',').some((part) => matchesSingleCompound(this, part))
  }

  closest(selector: string): MiniElement | null {
    if (this.matches(selector)) return this
    let cur: MiniElement | null = this.parentElement
    while (cur) {
      if (cur.matches(selector)) return cur
      cur = cur.parentElement
    }
    return null
  }

  querySelectorAll<T extends MiniElement = MiniElement>(selector: string): T[] {
    const list: MiniElement[] = []
    collectDescendants(this, list)
    return list.filter((el) => el.matches(selector)) as T[]
  }

  querySelector<T extends MiniElement = MiniElement>(selector: string): T | null {
    const list: MiniElement[] = []
    collectDescendants(this, list)
    return (list.find((el) => el.matches(selector)) as T | undefined) ?? null
  }

  focus(): void {
    this.ownerDocument.activeElement = this
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body
    }
  }

  click(): void {
    if (this.disabled) return
    this.dispatchEvent(new MiniEvent('click', { bubbles: true, cancelable: true }))
  }

  getBoundingClientRect(): RectLike {
    return { ...this.boundingRect }
  }

  getClientRects(): RectLike[] {
    if (this.hidden || !this.isConnected) return []
    const display = this.style.display
    const visibility = this.style.visibility
    if (display === 'none' || visibility === 'hidden') return []
    return [this.getBoundingClientRect()]
  }
}

export class MiniDocument extends MiniNode {
  readonly documentElement: MiniElement
  readonly head: MiniElement
  readonly body: MiniElement
  readonly windowTarget: MiniNode
  activeElement: MiniElement | null = null
  visibilityState: 'visible' | 'hidden' = 'visible'

  constructor() {
    super(9, '#document', null as unknown as MiniDocument)
    this.ownerDocument = this
    this.windowTarget = new MiniNode(0, '#window', this)
    this.documentElement = new MiniElement('html', this)
    this.head = new MiniElement('head', this)
    this.body = new MiniElement('body', this)
    this.appendChild(this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)

    const themeMeta = this.createElement('meta')
    themeMeta.setAttribute('name', 'theme-color')
    themeMeta.setAttribute('content', '#eef4fc')
    this.head.appendChild(themeMeta)

    const appleMeta = this.createElement('meta')
    appleMeta.setAttribute('name', 'apple-mobile-web-app-status-bar-style')
    appleMeta.setAttribute('content', 'default')
    this.head.appendChild(appleMeta)

    this.activeElement = this.body
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this)
  }

  createElementNS(ns: string, tag: string): MiniElement {
    return new MiniElement(tag, this, ns)
  }

  createTextNode(text: string): MiniText {
    return new MiniText(text, this)
  }

  createComment(text: string): MiniComment {
    return new MiniComment(text, this)
  }

  createDocumentFragment(): MiniDocumentFragment {
    return new MiniDocumentFragment(this)
  }

  querySelectorAll<T extends MiniElement = MiniElement>(selector: string): T[] {
    return this.documentElement.querySelectorAll<T>(selector)
  }

  querySelector<T extends MiniElement = MiniElement>(selector: string): T | null {
    return this.documentElement.querySelector<T>(selector)
  }

  getElementById(id: string): MiniElement | null {
    return this.querySelector(`#${id}`)
  }
}

export interface MiniDomHandle {
  document: MiniDocument
  window: Record<string, unknown>
  container: MiniElement
  setMatchMediaDark: (matches: boolean) => void
  flushRaf: (timestamp?: number) => void
  teardown: () => void
}

const PATCHABLE_GLOBAL_KEYS = [
  'window',
  'document',
  'Element',
  'HTMLElement',
  'Node',
  'Event',
  'KeyboardEvent',
  'PointerEvent',
  'TouchEvent',
  'getComputedStyle',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const

export function installMiniDom(): MiniDomHandle {
  const g = globalThis as Record<string, unknown>
  const previousDescriptors = new Map<string, PropertyDescriptor | undefined>()
  for (const key of PATCHABLE_GLOBAL_KEYS) {
    previousDescriptors.set(key, Object.getOwnPropertyDescriptor(g, key))
  }

  const document = new MiniDocument()
  const container = document.createElement('div')
  container.id = 'app-test-root'
  document.body.appendChild(container)

  let prefersDark = false
  const mqListeners = new Set<(event: MediaQueryListEvent) => void>()

  let nextRafId = 1
  const rafQueue = new Map<number, FrameRequestCallback>()

  const requestAnimationFrameShim = (cb: FrameRequestCallback): number => {
    const id = nextRafId++
    rafQueue.set(id, cb)
    return id
  }
  const cancelAnimationFrameShim = (id: number): void => {
    rafQueue.delete(id)
  }
  const flushRaf = (timestamp = 16): void => {
    const entries = Array.from(rafQueue.entries())
    rafQueue.clear()
    for (const [, cb] of entries) {
      cb(timestamp)
    }
  }

  const locationObj = { hash: '' }
  const historyObj = {
    replaceState: (_state: unknown, _title: string, url?: string | URL | null) => {
      if (typeof url === 'string' && url.startsWith('#')) {
        locationObj.hash = url
      }
    },
    pushState: (_state: unknown, _title: string, url?: string | URL | null) => {
      if (typeof url === 'string' && url.startsWith('#')) {
        locationObj.hash = url
      }
    },
  }

  const matchMediaShim = (query: string) => ({
    get matches() {
      return query.includes('dark') ? prefersDark : false
    },
    media: query,
    addEventListener: (_type: string, fn: (e: MediaQueryListEvent) => void) => {
      mqListeners.add(fn)
    },
    removeEventListener: (_type: string, fn: (e: MediaQueryListEvent) => void) => {
      mqListeners.delete(fn)
    },
    addListener: (fn: (e: MediaQueryListEvent) => void) => {
      mqListeners.add(fn)
    },
    removeListener: (fn: (e: MediaQueryListEvent) => void) => {
      mqListeners.delete(fn)
    },
  })

  const windowObj: Record<string, unknown> = {
    document,
    location: locationObj,
    history: historyObj,
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: {
      scale: 1,
      height: 844,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    selectedText: '',
    getSelection: () => ({
      toString: () => String(windowObj.selectedText ?? ''),
    }),
    setTimeout: (cb: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      globalThis.setTimeout(cb, ms, ...args),
    clearTimeout: (id: ReturnType<typeof setTimeout> | number | undefined) => globalThis.clearTimeout(id),
    setInterval: (cb: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) =>
      globalThis.setInterval(cb, ms, ...args),
    clearInterval: (id: ReturnType<typeof setInterval> | number | undefined) => globalThis.clearInterval(id),
    requestAnimationFrame: requestAnimationFrameShim,
    cancelAnimationFrame: cancelAnimationFrameShim,
    getComputedStyle: (el: MiniElement) => ({
      display: el.style.display || 'block',
      visibility: el.style.visibility || 'visible',
      overflowX: el.style.overflowX || 'visible',
    }),
    matchMedia: matchMediaShim,
    addEventListener: (
      type: string,
      fn: EventListenerOrEventListenerObject | null,
      opts?: boolean | AddEventListenerOptions,
    ) => document.windowTarget.addEventListener(type, fn, opts),
    removeEventListener: (
      type: string,
      fn: EventListenerOrEventListenerObject | null,
      opts?: boolean | EventListenerOptions,
    ) => document.windowTarget.removeEventListener(type, fn, opts),
    dispatchEvent: (event: MiniEvent) => document.windowTarget.dispatchEvent(event),
  }

  const prevDebounce = preactOptions.debounceRendering
  const prevPreactRaf = preactOptions.requestAnimationFrame
  const pendingRenders: Array<() => void> = []
  const pendingEffects: Array<() => void> = []
  let preactDepth = 0
  const drainPreact = () => {
    if (preactDepth > 0) return
    preactDepth += 1
    try {
      while (pendingRenders.length > 0 || pendingEffects.length > 0) {
        while (pendingRenders.length > 0) {
          const fn = pendingRenders.shift()
          preactDepth += 1
          try {
            fn?.()
          } finally {
            preactDepth -= 1
          }
        }
        if (pendingEffects.length > 0) {
          const fn = pendingEffects.shift()
          preactDepth += 1
          try {
            fn?.()
          } finally {
            preactDepth -= 1
          }
        }
      }
    } finally {
      preactDepth -= 1
    }
  }
  const runSync = (fn: () => void) => {
    preactDepth += 1
    try {
      fn()
    } finally {
      preactDepth -= 1
    }
    drainPreact()
  }
  syncRunners.set(document, runSync)
  preactOptions.debounceRendering = (cb) => {
    pendingRenders.push(cb)
    drainPreact()
  }
  preactOptions.requestAnimationFrame = (cb) => {
    pendingEffects.push(cb)
    drainPreact()
    return 0
  }

  const setGlobal = (key: string, value: unknown) => {
    Object.defineProperty(g, key, {
      configurable: true,
      writable: true,
      value,
    })
  }

  setGlobal('window', windowObj)
  setGlobal('document', document)
  setGlobal('Element', MiniElement)
  setGlobal('HTMLElement', MiniElement)
  setGlobal('Node', MiniNode)
  setGlobal('Event', MiniEvent)
  setGlobal('KeyboardEvent', MiniEvent)
  setGlobal('PointerEvent', MiniEvent)
  setGlobal('TouchEvent', MiniEvent)
  setGlobal('getComputedStyle', windowObj.getComputedStyle)
  setGlobal('requestAnimationFrame', requestAnimationFrameShim)
  setGlobal('cancelAnimationFrame', cancelAnimationFrameShim)

  const containersToUnmount = new Set<MiniElement>([container])
  trackedContainers.set(document, containersToUnmount)

  return {
    document,
    window: windowObj,
    container,
    setMatchMediaDark: (matches: boolean) => {
      prefersDark = matches
      for (const fn of mqListeners) {
        fn({ matches, media: '(prefers-color-scheme: dark)' } as MediaQueryListEvent)
      }
    },
    flushRaf,
    teardown: () => {
      runSync(() => {
        for (const c of containersToUnmount) {
          render(null, c as unknown as HTMLElement)
        }
      })
      rafQueue.clear()
      preactOptions.debounceRendering = prevDebounce
      preactOptions.requestAnimationFrame = prevPreactRaf
      trackedContainers.delete(document)
      syncRunners.delete(document)
      for (const key of PATCHABLE_GLOBAL_KEYS) {
        const desc = previousDescriptors.get(key)
        if (desc) {
          Object.defineProperty(g, key, desc)
        } else {
          delete g[key]
        }
      }
    },
  }
}

const trackedContainers = new WeakMap<MiniDocument, Set<MiniElement>>()
const syncRunners = new WeakMap<MiniDocument, (fn: () => void) => void>()

export function renderComponent(vnode: ComponentChild, container: MiniElement): MiniElement {
  trackedContainers.get(container.ownerDocument)?.add(container)
  const runSync = syncRunners.get(container.ownerDocument)
  if (runSync) {
    runSync(() => render(vnode, container as unknown as HTMLElement))
  } else {
    render(vnode, container as unknown as HTMLElement)
  }
  return container
}

export async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, 0)
  })
}

export function renderHook<TProps, TResult>(
  hookFn: (props: TProps) => TResult,
  initialProps: TProps,
  dom: MiniDomHandle,
): {
  result: { current: TResult }
  rerender: (nextProps: TProps) => void
  unmount: () => void
} {
  const container = dom.document.createElement('div')
  dom.document.body.appendChild(container)
  trackedContainers.get(dom.document)?.add(container)
  const result = {} as { current: TResult }

  function Harness(props: { hookProps: TProps }) {
    result.current = hookFn(props.hookProps)
    return null
  }

  const runSync = syncRunners.get(dom.document) ?? ((fn: () => void) => fn())
  runSync(() => render(h(Harness, { hookProps: initialProps }), container as unknown as HTMLElement))

  return {
    result,
    rerender: (nextProps: TProps) => {
      runSync(() => render(h(Harness, { hookProps: nextProps }), container as unknown as HTMLElement))
    },
    unmount: () => {
      runSync(() => render(null, container as unknown as HTMLElement))
      trackedContainers.get(dom.document)?.delete(container)
      if (container.parentNode) {
        dom.document.body.removeChild(container)
      }
    },
  }
}
