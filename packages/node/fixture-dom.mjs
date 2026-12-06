import assert from 'node:assert/strict';

const voidElements = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const rawTextElements = new Set(['script', 'style', 'textarea', 'title']);
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const unescape = text => text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (match, name) =>
  name[0] === '#' ? String.fromCodePoint(Number(name[1] === 'x' ? '0x' + name.slice(2) : name.slice(1))) : entities[name] ?? match);
const dash = name => name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

class FixtureNode extends EventTarget {
  parentNode = null;
  childNodes = [];
  constructor(document, type, name) {
    super();
    this.ownerDocument = document;
    this.nodeType = type;
    this.nodeName = name;
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get nextSibling() {
    const siblings = this.parentNode?.childNodes;
    return siblings?.[siblings.indexOf(this) + 1] ?? null;
  }
  get previousSibling() {
    const siblings = this.parentNode?.childNodes;
    return siblings?.[siblings.indexOf(this) - 1] ?? null;
  }
  get children() { return this.childNodes.filter(node => node.nodeType === 1); }
  get textContent() {
    if (this.nodeType === 3 || this.nodeType === 8) return this.nodeValue;
    return this.childNodes.filter(node => node.nodeType !== 8).map(node => node.textContent).join('');
  }
  set textContent(value) {
    this.clear();
    if (value !== '' && value != null) this.appendChild(this.ownerDocument.createTextNode(value));
  }
  clear() {
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes.length = 0;
  }
  appendChild(node) { return this.insertBefore(node, null); }
  append(...nodes) {
    for (const node of nodes) this.appendChild(typeof node === 'string' ? this.ownerDocument.createTextNode(node) : node);
  }
  insertBefore(node, reference) {
    if (node === reference) return node;
    if (node.nodeType === 11) {
      for (const child of [...node.childNodes]) this.insertBefore(child, reference);
      return node;
    }
    node.parentNode?.removeChild(node);
    const index = reference === null ? this.childNodes.length : this.childNodes.indexOf(reference);
    assert(index >= 0, 'Fixture insertBefore reference is not a child');
    this.childNodes.splice(index, 0, node);
    node.parentNode = this;
    return node;
  }
  removeChild(node) {
    const index = this.childNodes.indexOf(node);
    assert(index >= 0, 'Fixture removeChild node is not a child');
    this.childNodes.splice(index, 1);
    node.parentNode = null;
    return node;
  }
  replaceChild(node, old) { this.insertBefore(node, old); return this.removeChild(old); }
  contains(node) {
    for (; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  getElementsByTagName(tag) {
    const upper = tag.toUpperCase();
    const result = [];
    function visit(element) {
      for (const child of element.childNodes) {
        if (child.nodeType === 1 && (upper === '*' || child.nodeName === upper)) result.push(child);
        visit(child);
      }
    }
    visit(this);
    return result;
  }
  getElementsByClassName(name) {
    const classes = String(name).trim().split(/\s+/);
    return this.getElementsByTagName('*').filter(el => classes.every(c => el.className.split(/\s+/).includes(c)));
  }
  cloneNode(deep = false) {
    const doc = this.ownerDocument;
    const node = this.nodeType === 1 ? doc.createElement(this.localName)
      : this.nodeType === 3 ? doc.createTextNode(this.nodeValue)
      : this.nodeType === 8 ? doc.createComment(this.nodeValue)
      : doc.createDocumentFragment();
    if (this.nodeType === 1) {
      for (const [name, value] of this.attributes) node.setAttribute(name, value);
      Object.assign(node.style, this.style);
      for (const key of ['value', 'checked', 'selected', 'disabled']) if (key in this) node[key] = this[key];
    }
    if (deep) for (const child of this.childNodes) node.appendChild(child.cloneNode(true));
    return node;
  }
}

class FixtureElement extends FixtureNode {
  attributes = new Map();
  style = Object.create(null);
  constructor(document, tag) {
    super(document, 1, tag.toUpperCase());
    this.tagName = this.nodeName;
    this.localName = tag;
  }
  get id() { return this.getAttribute('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  get className() { return this.getAttribute('class') ?? ''; }
  set className(value) { this.setAttribute('class', value); }
  get innerHTML() {
    return this.childNodes.map(n => n.nodeType === 1
      ? '<' + n.localName + [...n.attributes].map(([k, v]) => ` ${k}="${v}"`).join('') + '>' +
        (voidElements.has(n.localName) ? '' : n.innerHTML + '</' + n.localName + '>')
      : n.nodeType === 8 ? '<!--' + n.nodeValue + '-->' : n.nodeValue).join('');
  }
  set innerHTML(html) {
    this.clear();
    this.ownerDocument.parse(String(html), this, false);
  }
  get innerText() { return this.textContent; }
  set innerText(value) { this.textContent = value; }
  get text() { return this.textContent; }
  set text(value) { this.textContent = value; }
  get src() { return this.resolve('src'); }
  set src(value) { this.setAttribute('src', value); }
  get href() { return this.resolve('href'); }
  set href(value) { this.setAttribute('href', value); }
  resolve(name) {
    const value = this.getAttribute(name);
    return value === null ? '' : new URL(value, this.ownerDocument.url).href;
  }
  getAttribute(name) { return this.attributes.get(name.toLowerCase()) ?? null; }
  getAttributeNode(name) {
    const value = this.getAttribute(name);
    return value === null ? null : { name, value, nodeValue: value, specified: true };
  }
  hasAttribute(name) { return this.attributes.has(name.toLowerCase()); }
  setAttribute(name, value) {
    name = name.toLowerCase();
    value = String(value);
    this.attributes.set(name, value);
    if (name === 'style') {
      for (const item of value.split(';')) {
        const split = item.indexOf(':');
        if (split >= 0) this.style[dash(item.slice(0, split).trim())] = item.slice(split + 1).trim();
      }
    } else if (['checked', 'selected', 'disabled'].includes(name)) this[name] = true;
    else if (['value', 'type', 'name', 'title', 'tabindex'].includes(name)) this[name] = value;
  }
  removeAttribute(name) { this.attributes.delete(name.toLowerCase()); }
  get clientWidth() { return this.dimension('width'); }
  get clientHeight() { return this.dimension('height'); }
  get offsetWidth() { return this.clientWidth; }
  get offsetHeight() { return this.clientHeight; }
  get offsetTop() { return 0; }
  get offsetLeft() { return 0; }
  get offsetParent() { return this.parentElement; }
  dimension(name) {
    if (this.style.display === 'none') return 0;
    const style = this.style[name];
    if (style?.endsWith('px')) return Number.parseFloat(style);
    if (style?.endsWith('%')) return Number.parseFloat(style) * (this.parentElement?.dimension(name) ?? this.ownerDocument[name]) / 100;
    if (this.localName === 'body' || this.localName === 'html' || this.id === 'viewContainer')
      return this.ownerDocument[name];
    return 0;
  }
  getBoundingClientRect() {
    const width = this.clientWidth, height = this.clientHeight;
    return { width, height, x: 0, y: 0, left: 0, top: 0, right: width, bottom: height };
  }
}

class FixtureCanvas extends FixtureElement {
  #gl;
  #width = 300;
  #height = 150;
  // The runtime reads both surface dimensions on every draw. Reflect them on
  // attribute mutation so timed draws don't reparse unchanged attribute text.
  get width() { return this.#width; }
  set width(value) { this.setAttribute('width', value); }
  get height() { return this.#height; }
  set height(value) { this.setAttribute('height', value); }
  setAttribute(name, value) {
    const key = name.toLowerCase();
    super.setAttribute(key, value);
    if (key === 'width') this.#width = Number(this.attributes.get(key));
    if (key === 'height') this.#height = Number(this.attributes.get(key));
  }
  removeAttribute(name) {
    const key = name.toLowerCase();
    super.removeAttribute(key);
    if (key === 'width') this.#width = 300;
    if (key === 'height') this.#height = 150;
  }
  dimension(name) { return super.dimension(name) || this[name]; }
  getContext(kind, attributes) {
    if (kind === 'webgl2') return null;
    if (kind !== 'webgl' && kind !== 'experimental-webgl')
      throw new DOMException(`Fixture canvas does not support ${kind}`, 'NotSupportedError');
    return this.#gl ??= this.ownerDocument.acquireContext(this, { ...attributes, antialias: false });
  }
}

function imageElement(image, document) {
  // Keep the platform Image's real brand and IDL members. Attach only the
  // fixture tree/attribute operations needed when an image is put in the DOM.
  Object.assign(image, { ownerDocument: document, nodeType: 1, nodeName: 'IMG', tagName: 'IMG',
    localName: 'img', parentNode: null, childNodes: [], attributes: new Map(), style: Object.create(null) });
  for (const prototype of [FixtureNode.prototype, FixtureElement.prototype]) {
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(prototype))) {
      if (name !== 'constructor' && name !== 'src') Object.defineProperty(image, name, descriptor);
    }
  }
  Object.defineProperty(image, 'setAttribute', { value(name, value) {
    FixtureElement.prototype.setAttribute.call(this, name, value);
    if (name.toLowerCase() === 'src') this.src = value;
  } });
  return image;
}

export class FixtureDocument extends FixtureNode {
  readyState = 'loading';
  compatMode = 'CSS1Compat';
  #insertion;
  constructor({ url, width, height, acquireContext, Image, runScript, loadResource, reportImageError, observeImage, window }) {
    super(null, 9, '#document');
    Object.assign(this, { url, width, height, acquireContext, Image, runScript, loadResource, reportImageError, observeImage, defaultView: window });
    this.documentElement = new FixtureElement(this, 'html');
    this.head = new FixtureElement(this, 'head');
    this.body = new FixtureElement(this, 'body');
    this.appendChild(this.documentElement);
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }
  createElement(tag) {
    tag = tag.toLowerCase();
    if (tag === 'canvas') return new FixtureCanvas(this, tag);
    if (tag === 'img' && this.Image) {
      const image = imageElement(new this.Image(), this);
      if (this.reportImageError) image.addEventListener('error', event => this.reportImageError(image, event));
      this.observeImage?.(image);
      return image;
    }
    return new FixtureElement(this, tag);
  }
  createTextNode(value) { return Object.assign(new FixtureNode(this, 3, '#text'), { nodeValue: String(value) }); }
  createComment(value) { return Object.assign(new FixtureNode(this, 8, '#comment'), { nodeValue: String(value) }); }
  createDocumentFragment() { return new FixtureNode(this, 11, '#document-fragment'); }
  getElementById(id) { return this.getElementsByTagName('*').find(node => node.id === id) ?? null; }
  write(...parts) {
    assert(this.#insertion, 'Fixture document.write outside a parser script');
    this.#insertion.pending.push(parts.join(''));
  }
  #execute(node, parent) {
    const before = this.#insertion;
    const insertion = { pending: [] };
    this.#insertion = insertion;
    try {
      const src = node.src;
      const code = src ? this.loadResource(src).toString() : node.text;
      this.runScript(code, src || this.url.href + '#inline');
      // Parser-inserted scripts execute after the current classic script.
      for (const html of insertion.pending) this.parse(html, parent, true);
    } finally {
      this.#insertion = before;
    }
  }
  parse(html, root = this.head, documentMode = true) {
    const parents = [root];
    const current = () => parents.at(-1);
    const tagRe = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-z][a-z0-9:-]*(?:[^>"']|"[^"]*"|'[^']*')*>/ig;
    const attributeRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let cursor = 0, match;
    const text = value => { if (value) current().appendChild(this.createTextNode(unescape(value))); };
    while ((match = tagRe.exec(html))) {
      const markup = match[0];
      text(html.slice(cursor, match.index));
      cursor = tagRe.lastIndex;
      if (markup.startsWith('<!--')) {
        current().appendChild(this.createComment(markup.slice(4, -3)));
        continue;
      }
      if (markup.startsWith('<!')) continue;
      const [, closing, rawName] = /^<(\/?)([a-z][a-z0-9:-]*)/i.exec(markup);
      const name = rawName.toLowerCase();
      if (documentMode && ['html', 'head', 'body'].includes(name)) {
        if (name === 'body' || (name === 'head' && closing)) parents.splice(0, parents.length, this.body);
        continue;
      }
      if (closing) {
        const index = parents.findLastIndex(node => node.localName === name);
        if (index > 0) parents.length = index;
        continue;
      }
      // Avoid starting loads for jQuery's inert innerHTML feature probes.
      const node = name === 'img' && !documentMode ? new FixtureElement(this, name) : this.createElement(name);
      for (const [, key, quoted, single, bare] of markup.slice(1 + rawName.length, -1).matchAll(attributeRe)) {
        const value = unescape(quoted ?? single ?? bare ?? '');
        if (node.setAttribute) node.setAttribute(key, value);
        else node[key] = value;
      }
      current().appendChild(node);
      if (rawTextElements.has(name)) {
        const end = new RegExp('</' + name + '\\s*>', 'ig');
        end.lastIndex = cursor;
        const terminator = end.exec(html);
        assert(terminator, `Unterminated fixture ${name}`);
        const value = html.slice(cursor, terminator.index);
        if (value) node.appendChild(this.createTextNode(value));
        cursor = tagRe.lastIndex = end.lastIndex;
        if (documentMode && name === 'script' && (!node.getAttribute('type') || node.getAttribute('type') === 'text/javascript'))
          this.#execute(node, current());
      } else if (documentMode && name === 'link' && node.getAttribute('rel') === 'stylesheet') {
        this.loadResource(node.href);
      } else if (!voidElements.has(name) && !markup.endsWith('/>')) parents.push(node);
    }
    text(html.slice(cursor));
  }
}

export function fixtureComputedStyle(element) {
  const defaults = {
    display: ['span', 'a', 'img'].includes(element.localName) ? 'inline' : 'block',
    position: 'static', visibility: 'visible', opacity: '1',
    width: element.clientWidth + 'px', height: element.clientHeight + 'px',
    boxSizing: 'content-box',
  };
  const style = { ...defaults, ...element.style };
  return { ...style, 'background-color': element.id === 'stage' ? 'rgb(241, 241, 241)' : 'rgba(0, 0, 0, 0)',
    getPropertyValue(name) { return style[dash(name)] ?? ''; } };
}

export function fixtureXMLHttpRequest(load) {
  return class FixtureXMLHttpRequest extends EventTarget {
    readyState = 0;
    status = 0;
    responseText = '';
    response = null;
    responseType = '';
    #url;
    #async;
    #active;
    open(method, url, async = true) {
      assert.equal(method, 'GET', 'Fixture XHR only supports GET');
      this.#url = url;
      this.#async = async;
      this.#setState(1);
    }
    #setState(state) {
      this.readyState = state;
      const event = new Event('readystatechange');
      this.onreadystatechange?.(event);
      this.dispatchEvent(event);
    }
    overrideMimeType(type) {
      assert(/^text\/plain(?:; charset=utf-8)?$/.test(type), `Unsupported fixture XHR MIME: ${type}`);
    }
    send(body) {
      assert(this.readyState === 1 && (body == null), 'Invalid fixture XHR send');
      const request = this.#active = {};
      const receive = () => {
        if (request !== this.#active) return;
        let bytes;
        try {
          bytes = load(this.#url);
          this.status = 200;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          bytes = Buffer.alloc(0);
          this.status = 404;
        }
        this.#setState(2);
        this.responseText = bytes.toString();
        this.response = this.responseType === 'arraybuffer'
          ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
          : this.responseText;
        this.#setState(3);
        this.#setState(4);
        const event = new Event('load');
        this.onload?.(event);
        this.dispatchEvent(event);
      };
      if (this.#async) queueMicrotask(receive);
      else receive();
    }
    abort() { this.#active = undefined; this.readyState = 0; }
  };
}
