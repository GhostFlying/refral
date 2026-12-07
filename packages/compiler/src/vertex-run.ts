import type { LinkedProgram, TwoStageRunVariant, VertexRunVariant } from '@refral/core-api';

const uniform = 'ANGLE_defaultUniformBlock';
const block = 'ANGLE_DefaultUniformBlock';
const row = 'refralRow';
const rows = 'refralRows';
const instance = 'refralInstance';
const inner = 'refralRunEntry';
const io = 'RefralRunIO';
const resultName = 'refralResult';
const rowField = 'refralRowIndex';
const reserved = new Set([uniform, row, rows, instance, inner, io, resultName, rowField]);
const identifier = /^[A-Za-z_][A-Za-z_0-9]*$/;
const number = /^(?:0[xX][0-9a-fA-F]+[iu]?|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?[fiu]?)$/;

/** Inspect the entire linked fragment module, including generated helpers.
 * Unused helpers may conservatively veto fusion. Ignore comments and match
 * complete builtin calls so explicit LOD/gradient operations are not vetoed. */
export function fragmentUsesImplicitGradients(wgsl: string): boolean {
  const tokens = /\/\/|\/\*|\*\/|[A-Za-z_][A-Za-z_0-9]*|[\r\n]|[^\s]/g;
  const sensitive = /^(?:textureSample(?:Bias|Compare)?|(?:dpdx|dpdy|fwidth)(?:Fine|Coarse)?)$/;
  let depth = 0, lineComment = false, builtin = false;
  for (const [word] of wgsl.matchAll(tokens)) {
    if (word === '\n' || word === '\r') { lineComment = false; continue; }
    if (lineComment) continue;
    if (word === '//' && !depth) { lineComment = true; continue; }
    if (word === '/*') { depth++; continue; }
    if (word === '*/' && depth) { depth--; continue; }
    if (depth) continue;
    if (word === '(' && builtin) return true;
    builtin = sensitive.test(word);
  }
  return depth !== 0;
}
// Deliberately not the complete WGSL builtin set. In particular, no atomics,
// barriers, pointer arguments, subgroup/quad, or side effects on resources.
const pure = new Set(('abs acos acosh all any asin asinh atan atanh atan2 ceil clamp cos cosh cross degrees determinant ' +
  'distance dot exp exp2 faceForward floor fma fract frexp inverseSqrt ldexp length log log2 max min mix modf ' +
  'normalize pow radians reflect refract round saturate sign sin sinh smoothstep sqrt step tan tanh transpose trunc ' +
  'countLeadingZeros countOneBits countTrailingZeros extractBits firstLeadingBit firstTrailingBit insertBits reverseBits ' +
  'pack4x8snorm pack4x8unorm pack2x16snorm pack2x16unorm pack2x16float unpack4x8snorm unpack4x8unorm ' +
  'unpack2x16snorm unpack2x16unorm unpack2x16float select textureDimensions textureLoad textureNumLevels ' +
  'textureSampleLevel textureSample textureSampleCompareLevel').split(' '));

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Uncertified draw record');
}

interface Token { word: string; start: number; end: number }
function tokenize(source: string): Token[] {
  // Sticky scanning ensures no byte outside the permitted token/comment subset is dropped.
  const lex = /\s+|\/\/[^\r\n]*|[A-Za-z_][A-Za-z_0-9]*|0[xX][0-9a-fA-F]+[iu]?|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?[fiu]?|->|==|!=|<=|>=|&&|\|\||[+*/%&|^\-]=|\+\+|--|[@{}():;,<>.\[\]=!~+*/%&|^\-]/y;
  const result: Token[] = [];
  let start = 0;
  while (start < source.length) {
    const match = lex.exec(source);
    check(match);
    const word = match[0];
    if (!/^\s|^\/\//.test(word)) result.push({ word, start, end: lex.lastIndex });
    start = lex.lastIndex;
  }
  return result;
}

interface Type { name: string; element?: Type; count?: number }
type Attributes = Map<string, string>;
interface Member { name: string; type: Type; attrs: Attributes }
interface Fn {
  name: string; params: Member[]; result?: Omit<Member, 'name'>; attrs: Attributes;
  start: number; body: number; close: number; argsEnd: Token;
}
interface Layout {
  align: number; size: number; type: Type;
  stride?: number; element?: Layout;
  members?: Map<string, { offset: number; layout: Layout }>;
}
const scalar = /^(f32|i32|u32|bool)$/;
const vector = /^vec([234])$/;
const matrix = /^mat([234])x([234])$/;
const resource = /^texture_(?:2d|cube)$/;
const vertexBuiltins = new Set(['position', 'vertex_index', 'instance_index']);
const assignments = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=']);
const precedence = new Map(['||', '&&', '|', '^', '&', '== !=', '< > <= >=', '<< >>', '+ -', '* / %']
  .flatMap((group, i) => group.split(' ').map(word => [word, i + 1] as const)));

function rounded(size: number, alignment: number): number {
  const result = Math.ceil(size / alignment) * alignment;
  check(Number.isSafeInteger(result));
  return result;
}

interface Local { type?: Type; mutable?: boolean }
interface Reference { writable: boolean; bounded?: Type }
const value: Reference = { writable: false };
const plainRef: Reference = { writable: true };
const typeText = (type: Type): string => type.element
  ? `${type.name}<${typeText(type.element)}${type.count === undefined ? '' : ', ' + type.count}>` : type.name;
const attrsText = (attrs: Attributes) => [...attrs].map(([name, value]) => `@${name}${value ? '(' + value + ')' : ''} `).join('');
const memberText = (m: Member) => `${attrsText(m.attrs)}${m.name}: ${typeText(m.type)}`;

class Module {
  readonly tokens: Token[];
  readonly structs = new Map<string, Member[]>();
  readonly functions = new Map<string, Fn>();
  readonly globals = new Map<string, { type: Type; space: string }>();
  readonly edits: { start: number; end: number; replacement: string }[] = [];
  private readonly symbols = new Set<string>();
  private readonly bindings = new Set<string>();
  private readonly fields = new Set<string>();
  private readonly layouts = new Map<string, Layout>();
  private readonly visiting = new Set<string>();
  private position = 0;
  private scopes: Map<string, Local>[] = [];
  private calls = new Set<string>();
  private accessesDriverInstance = false;
  private diagnostic = false;
  private replacedBlock = false;

  private readonly source: string;
  private readonly binding: 0 | 1;

  private readonly program: LinkedProgram;
  private readonly stage: 'vertex' | 'fragment';
  private readonly both: boolean;

  constructor(program: LinkedProgram, stage: 'vertex' | 'fragment' = 'vertex', both = false) {
    this.program = program;
    this.stage = stage;
    this.both = both;
    this.source = stage === 'vertex' ? program.vertexWGSL : program.fragmentWGSL;
    this.binding = stage === 'vertex' ? 0 : 1;
    this.tokens = tokenize(this.source);
  }
  private peek(next = 0) { return this.tokens[this.position + next]?.word ?? ''; }
  private take() { const token = this.tokens[this.position++]; check(token); return token; }
  private eat(word: string) { if (this.peek() !== word) return false; this.position++; return true; }
  private expect(word: string) { const token = this.take(); check(token.word === word); return token; }
  private name() { const { word } = this.take(); check(identifier.test(word) && !reserved.has(word)); return word; }
  private unique(name: string) { check(!this.symbols.has(name) && !pure.has(name)); this.symbols.add(name); }
  private integer() {
    const { word } = this.take();
    check(/^(?:0|[1-9][0-9]*)$/.test(word));
    const value = Number(word);
    check(Number.isSafeInteger(value) && value <= 0xffffffff);
    return value;
  }

  private attrs(allowed: string[]): Attributes {
    const result: Attributes = new Map();
    while (this.eat('@')) {
      const name = this.name();
      check(allowed.includes(name) && !result.has(name));
      let value = '';
      if (name !== 'vertex' && name !== 'fragment' && name !== 'invariant') {
        this.expect('(');
        if (name === 'builtin') {
          value = this.name();
          check(vertexBuiltins.has(value) || this.both && value === 'front_facing');
        } else if (name === 'interpolate') {
          value = this.name();
          check(['flat', 'linear', 'perspective'].includes(value));
          if (this.eat(',')) {
            const sampling = this.name();
            check(['center', 'centroid', 'sample', 'first', 'either'].includes(sampling));
            value += ', ' + sampling;
          }
        } else value = String(this.integer());
        this.expect(')');
      }
      result.set(name, value);
    }
    return result;
  }

  private type(): Type {
    const name = this.name();
    if (name === 'ptr' && this.stage === 'fragment') {
      this.expect('<'); this.expect('function'); this.expect(',');
      const element = this.type(); this.expect('>');
      return { name, element };
    }
    if (vector.test(name) || matrix.test(name) || resource.test(name) || name === 'array') {
      this.expect('<');
      const element = this.type();
      let count: number | undefined;
      if (name === 'array') { this.expect(','); count = this.integer(); check(count > 0); }
      else check(scalar.test(element.name));
      this.expect('>');
      return count === undefined ? { name, element } : { name, element, count };
    }
    return { name };
  }

  private member(attrs: Attributes): Member {
    const name = this.name(); this.expect(':');
    return { name, type: this.type(), attrs };
  }

  private declaration(): void {
    const start = this.tokens[this.position]!.start;
    if (this.eat(';')) return;
    const attrs = this.attrs(['group', 'binding', this.stage]);
    if (this.eat('diagnostic')) {
      check(!attrs.size && !this.diagnostic);
      this.diagnostic = true;
      this.expect('('); this.expect('warning'); this.expect(','); this.expect('derivative_uniformity');
      this.expect(')'); this.expect(';');
    } else if (this.eat('struct')) {
      check(!attrs.size);
      const name = this.name(); this.unique(name);
      const members: Member[] = [];
      this.expect('{');
      while (!this.eat('}')) {
        const member = this.member(this.attrs(['location', 'builtin', 'interpolate', 'invariant', 'size', 'align']));
        check(!members.some(other => other.name === member.name));
        this.fields.add(member.name);
        members.push(member);
        if (!this.eat(',')) { this.expect('}'); break; }
      }
      check(members.length);
      this.structs.set(name, members);
    } else if (this.eat('var')) {
      let space = '';
      if (this.eat('<')) {
        space = this.take().word;
        check(space === 'uniform' || space === 'private');
        this.expect('>');
      }
      const token = this.take();
      const name = token.word;
      check(identifier.test(name) && (!reserved.has(name) || name === uniform));
      this.unique(name);
      this.expect(':');
      const type = this.type();
      if (space === 'private') check(!attrs.size);
      else {
        check(attrs.size === 2 && attrs.has('group') && attrs.has('binding'));
        const key = attrs.get('group') + ':' + attrs.get('binding');
        check(!this.bindings.has(key)); this.bindings.add(key);
        if (key === '0:' + this.binding) {
          check(name === uniform && space === 'uniform' && type.name === block);
          this.replacedBlock = true;
        } else if (key === '2:0') check(name === 'ANGLEUniforms' && space === 'uniform' && type.name === 'ANGLEUniformBlock');
        else {
          const binding = Number(attrs.get('binding'));
          check(attrs.get('group') === '1' && !space && this.program.samplers.some(sampler => {
            const texture = type.name === (sampler.type === 0x8b60 ? 'texture_cube' : 'texture_2d');
            if (!texture && type.name !== 'sampler') return false;
            if (texture && type.element?.name !== 'f32') return false;
            const first = texture ? sampler.textureBinding : sampler.samplerBinding;
            const slot = (binding - first) / 2;
            return Number.isInteger(slot) && slot >= 0 && slot < sampler.size;
          }));
        }
      }
      if (this.eat('=')) {
        check(space === 'private' && name !== uniform);
        // Only literal/constructor initializers are considered here. All names in
        // function bodies, including uses of module globals, resolve separately.
        this.expression(1, true);
      }
      const end = this.expect(';').end;
      if (name === uniform) {
        check(this.replacedBlock && space === 'uniform' && attrs.get('group') === '0' && attrs.get('binding') === String(this.binding));
        this.edits.push({ start, end, replacement: `@group(0) @binding(${this.binding}) var<storage, read> ${rows} : array<${block}>;\nvar<private> ${row} : u32;` });
      }
      this.globals.set(name, { type, space });
    } else if (this.eat('fn')) {
      check(!attrs.size || (attrs.size === 1 && attrs.has(this.stage)));
      const name = this.name(); this.unique(name);
      this.expect('(');
      const params: Member[] = [];
      while (this.peek() !== ')') {
        const member = this.member(this.attrs(this.both ? ['location', 'builtin', 'interpolate'] : ['location', 'builtin']));
        check(!params.some(other => other.name === member.name));
        params.push(member);
        if (!this.eat(',')) break;
      }
      const argsEnd = this.expect(')');
      let result: Fn['result'];
      if (this.eat('->')) result = { attrs: this.attrs(['location', 'builtin', 'invariant']), type: this.type() };
      const body = this.position;
      this.expect('{');
      let depth = 1;
      while (depth) {
        const { word } = this.take();
        if (word === '{') depth++;
        if (word === '}') depth--;
      }
      this.functions.set(name, { name, params, attrs, start, body, close: this.position, argsEnd, ...(result ? { result } : {}) });
    } else check(false);
  }

  private known(type: Type): void {
    check(scalar.test(type.name) || vector.test(type.name) || matrix.test(type.name) || resource.test(type.name)
      || type.name === 'array' || type.name === 'sampler' || this.structs.has(type.name));
    if (type.element) this.known(type.element);
  }

  private local(name: string): Local | undefined {
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      const found = this.scopes[i]!.get(name);
      if (found) return found;
    }
    return undefined;
  }

  // Pointer values never enter expression evaluation. A helper parameter can
  // only be dereferenced or forwarded to another proved function parameter.
  // Address-of is restricted to a whole, explicitly typed function variable.
  private pointerArgument(type: Type): void {
    const address = this.eat('&');
    const local = this.local(this.name());
    check(local?.type && (address ? local.mutable && typeText(local.type) === typeText(type.element!)
      : typeText(local.type) === typeText(type)));
    check(this.peek() === ',' || this.peek() === ')');
  }

  private expression(minimum = 1, constant = false): Reference {
    let ref = value;
    if (this.eat('!') || this.eat('~') || this.eat('-')) this.expression(11, constant);
    else if (this.stage === 'fragment' && this.eat('*')) {
      const pointer = this.local(this.name())?.type;
      check(!constant && pointer?.name === 'ptr' && this.peek() !== '.' && this.peek() !== '[');
      ref = { writable: true, bounded: pointer.element! };
    } else if (this.eat('(')) { ref = this.expression(1, constant); this.expect(')'); }
    else {
      const token = this.take();
      const word = token.word;
      if (!number.test(word) && word !== 'true' && word !== 'false') {
        check(identifier.test(word));
        const local = this.local(word);
        const global = this.globals.get(word);
        const constructor = scalar.test(word) || vector.test(word) || matrix.test(word) || word === 'array' || this.structs.has(word);
        if (!local && (vector.test(word) || matrix.test(word) || word === 'array' || word === 'bitcast') && this.peek() === '<') {
          this.expect('<'); this.known(this.type());
          if (word === 'array') { this.expect(','); this.integer(); }
          this.expect('>'); check(this.peek() === '(');
        }
        if (this.eat('(')) {
          const fn = this.functions.get(word);
          check(!local && !global && (constructor || word === 'bitcast' || !constant &&
            (fn || pure.has(word) && !(this.stage === 'fragment' && word === 'textureSample'))));
          if (fn) this.calls.add(word);
          let argc = 0;
          while (!this.eat(')')) {
            const param = fn?.params[argc++]?.type;
            if (param?.name === 'ptr') this.pointerArgument(param);
            else this.expression(1, constant);
            if (!this.eat(',')) { this.expect(')'); break; }
          }
          if (this.both && fn) check(argc === fn.params.length);
        } else {
          check(!constant && (local || global) && local?.type?.name !== 'ptr');
          if (local ? !this.both || local.mutable : global?.space === 'private') ref = plainRef;
          if (word === uniform) {
            if (this.both) ref = { writable: false, bounded: global!.type };
            this.edits.push({ start: token.start, end: token.end, replacement: `${rows}[${row}]` });
          }
        }
      }
    }
    while (true) {
      if (this.eat('.')) {
        const member = this.name();
        if (ref.bounded) {
          const type: Type = ref.bounded;
          const vec = vector.exec(type.name);
          let nested = this.structs.get(type.name)?.find(field => field.name === member)?.type;
          if (vec && /^[xyzw]{1,4}$|^[rgba]{1,4}$/.test(member)) {
            const letters = /^[xyzw]+$/.test(member) ? 'xyzw' : 'rgba';
            check([...member].every(c => letters.indexOf(c) < Number(vec[1])));
            // Multi-component swizzles are values, never writable references.
            if (member.length === 1) nested = type.element!;
            else {
              ref = { writable: false, bounded: { name: 'vec' + member.length, element: type.element! } };
              continue;
            }
          }
          check(nested);
          ref = { writable: ref.writable, bounded: nested };
        } else check(this.fields.has(member) || /^[xyzw]{1,4}$|^[rgba]{1,4}$/.test(member));
        if (member === 'baseInstance' || member === 'acbBufferOffsets') this.accessesDriverInstance = true;
        continue;
      }
      if (this.eat('[')) {
        if (ref.bounded) {
          const type: Type = ref.bounded;
          const vec = vector.exec(type.name), mat = matrix.exec(type.name);
          const word = this.take().word;
          check(/^(0|[1-9][0-9]*)[iu]?$/.test(word));
          check(Number(word.replace(/[iu]$/, '')) < (type.count ?? Number((vec ?? mat)?.[1])));
          ref = { writable: ref.writable, bounded: mat ? { name: 'vec' + mat[2], element: type.element! } : type.element! };
        } else this.expression(1, constant);
        this.expect(']'); continue;
      }
      const next = this.peek();
      const shift = (next === '<' || next === '>') && this.peek(1) === next &&
        this.tokens[this.position]!.end === this.tokens[this.position + 1]!.start;
      const level = precedence.get(shift ? next + next : next) ?? 0;
      if (level < minimum) return ref;
      this.position += shift ? 2 : 1;
      this.expression(level + 1, constant);
      ref = value;
    }
  }

  private statement(simple = false): void {
    const word = this.peek();
    if (word === 'var' || word === 'let' || word === 'const') {
      this.take();
      const name = this.name();
      check(!this.symbols.has(name) && !pure.has(name) && !this.scopes.some(scope => scope.has(name)));
      const type = this.eat(':') ? this.type() : undefined;
      if (type) this.known(type);
      if (this.eat('=')) this.expression();
      this.scopes.at(-1)!.set(name, { ...(type ? { type } : {}), mutable: word === 'var' });
      if (!simple) this.expect(';');
    } else if (simple) {
      const { writable } = this.expression();
      if (assignments.has(this.peek())) { check(writable); this.take(); this.expression(); }
      else if (this.peek() === '++' || this.peek() === '--') { check(writable); this.take(); }
    } else if (word === '{') this.body();
    else if (this.eat('if')) {
      this.expression();
      this.body();
      if (this.eat('else')) {
        if (this.peek() === 'if') this.statement(); else this.body();
      }
    } else if (this.eat('for')) {
      this.scopes.push(new Map());
      this.expect('(');
      if (!this.eat(';')) { this.statement(true); this.expect(';'); }
      if (!this.eat(';')) { this.expression(); this.expect(';'); }
      if (!this.eat(')')) { this.statement(true); this.expect(')'); }
      this.body();
      this.scopes.pop();
    } else if (this.eat('while')) { this.expression(); this.body(); }
    else if (this.eat('loop') || this.eat('continuing')) this.body();
    else if (this.eat('return') || this.eat('break') || this.eat('continue')) {
      if (word === 'break') { if (this.eat('if')) this.expression(); }
      else if (word === 'return' && this.peek() !== ';') this.expression();
      this.expect(';');
    } else if (!this.eat(';')) {
      this.statement(true);
      this.expect(';');
    }
  }

  private body(): void {
    this.expect('{');
    this.scopes.push(new Map());
    while (!this.eat('}')) this.statement();
    this.scopes.pop();
  }

  private layout(type: Type): Layout {
    if (type.name === 'f32' || type.name === 'i32' || type.name === 'u32') return { size: 4, align: 4, type };
    const vec = vector.exec(type.name);
    if (vec) {
      this.layout(type.element!); // reject non-host-shareable scalars
      const count = Number(vec[1]);
      return { size: count * 4, align: count === 2 ? 8 : 16, type };
    }
    const mat = matrix.exec(type.name);
    if (mat || type.name === 'array') {
      check(!mat || type.element?.name === 'f32');
      const element = this.layout(mat ? { name: 'vec' + mat[2], element: type.element! } : type.element!);
      const stride = rounded(element.size, element.align);
      const size = stride * (mat ? Number(mat[1]) : type.count!);
      check(Number.isSafeInteger(size));
      return { size, align: element.align, stride, element, type };
    }
    const cached = this.layouts.get(type.name);
    if (cached) return cached;
    const struct = this.structs.get(type.name);
    check(struct && !this.visiting.has(type.name));
    this.visiting.add(type.name);
    let size = 0, align = 1;
    const members: NonNullable<Layout['members']> = new Map();
    for (const member of struct) {
      check([...member.attrs.keys()].every(key => key === 'align' || key === 'size'));
      const layout = this.layout(member.type);
      const memberAlign = Number(member.attrs.get('align') ?? layout.align);
      const memberSize = Number(member.attrs.get('size') ?? layout.size);
      check(memberAlign >= layout.align && Number.isInteger(Math.log2(memberAlign)) && memberSize >= layout.size);
      const offset = rounded(size, memberAlign);
      size = offset + memberSize;
      align = Math.max(align, memberAlign);
      members.set(member.name, { offset, layout });
    }
    const result = { size: rounded(size, align), align, type, members };
    this.visiting.delete(type.name);
    this.layouts.set(type.name, result);
    return result;
  }

  private proveLayout(): number {
    const physical = this.layout({ name: block });
    const stride = rounded(physical.size, physical.align);
    check(stride === (this.binding === 0 ? this.program.vertexUniformBufferSize : this.program.fragmentUniformBufferSize) && stride > 0 && stride % 4 === 0 && stride <= 256 * 1024);
    // Compare every named reflected leaf, and require coverage of every physical
    // value byte (as opposed to implicit or explicit padding).
    const covered = new Set<number>();
    const unwrap = (layout: Layout): Layout => {
      if (!layout.type.name.startsWith('ANGLE_wrapped_')) return layout;
      const member = layout.members?.get('elem');
      check(layout.members?.size === 1 && member?.offset === 0);
      return member.layout;
    };
    const occupy = (at: number, size: number) => {
      check(at % 4 === 0 && at + size <= stride);
      for (let i = at; i < at + size; i += 4) { check(!covered.has(i)); covered.add(i); }
    };
    for (const leaf of this.program.uniforms) {
      const reflectedOffset = this.binding === 0 ? leaf.vertexOffset : leaf.fragmentOffset;
      if (reflectedOffset === null) continue;
      check(/^[A-Za-z_][A-Za-z_0-9]*(?:\[[0-9]+\])?(?:\.[A-Za-z_][A-Za-z_0-9]*(?:\[[0-9]+\])?)*$/.test(leaf.name));
      const path = leaf.name.split('.');
      let layout = physical, offset = 0;
      for (let i = 0; i < path.length; i++) {
        const [, name, subscript] = /^([^[]+)(?:\[([0-9]+)\])?$/.exec(path[i]!)!;
        const member = layout.members?.get('_u' + name);
        check(member);
        offset += member.offset;
        layout = member.layout;
        if (subscript === undefined || i === path.length - 1 && subscript === '0' && leaf.arrayStride) continue;
        const index = Number(subscript);
        check(layout.type.name === 'array' && index < layout.type.count!);
        offset += index * layout.stride!;
        layout = layout.element!;
      }
      check(offset === reflectedOffset);
      const count = leaf.size;
      check(Number.isSafeInteger(count) && count > 0 && count <= stride / 4);
      if (leaf.arrayStride) {
        check(layout.type.name === 'array' && count === layout.type.count && layout.stride === leaf.arrayStride);
        layout = layout.element!;
      } else check(count === 1);
      layout = unwrap(layout);
      const shape = ({ 5126: 'f32', 5124: 'i32', 35664: 'vec2:f32', 35665: 'vec3:f32', 35666: 'vec4:f32',
        35667: 'vec2:i32', 35668: 'vec3:i32', 35669: 'vec4:i32', 35670: 'u32', 35671: 'vec2:u32',
        35672: 'vec3:u32', 35673: 'vec4:u32', 35674: 'mat2x2:f32', 35675: 'mat3x3:f32', 35676: 'mat4x4:f32',
      } as Record<number, string>)[leaf.type];
      check(shape);
      const physicalShape = (item: Layout) => item.type.name + (item.type.element ? ':' + item.type.element.name : '');
      if (leaf.matrixStride) {
        const match = /^mat([234])x([234]):f32$/.exec(shape);
        check(match && layout.stride === leaf.matrixStride);
        const columns = Number(match[1]);
        check(physicalShape(layout) === shape || layout.type.name === 'array' && layout.type.count === columns);
        const column = unwrap(layout.element!);
        check(physicalShape(column) === 'vec' + match[2] + ':f32');
        for (let i = 0; i < count; i++) for (let j = 0; j < columns; j++)
          occupy(offset + i * leaf.arrayStride + j * leaf.matrixStride, column.size);
      } else {
        check(physicalShape(layout) === shape);
        for (let i = 0; i < count; i++) occupy(offset + i * leaf.arrayStride, layout.size);
      }
    }
    check(covered.size);
    const verify = (layout: Layout, at: number): void => {
      if (layout.members) for (const member of layout.members.values()) verify(member.layout, at + member.offset);
      else if (layout.element) {
        const count = layout.type.count ?? Number(matrix.exec(layout.type.name)![1]);
        for (let i = 0; i < count; i++) verify(layout.element, at + i * layout.stride!);
      } else for (let i = 0; i < layout.size; i += 4) check(covered.delete(at + i));
    };
    verify(physical, 0);
    check(!covered.size);
    return stride;
  }

  private proveBodies(entry: Fn): void {
    for (const members of this.structs.values()) for (const member of members) this.known(member.type);
    for (const global of this.globals.values()) this.known(global.type);
    const effects = new Map<string, { calls: Set<string>; instance: boolean }>();
    for (const fn of this.functions.values()) {
      const point = fn.name === 'refralPointMain';
      check(!fn.attrs.size || fn === entry || point);
      if (fn.result) {
        this.known(fn.result.type);
        if (!this.both) check(!fn.result.attrs.has('builtin') || fn.result.attrs.get('builtin') === 'position');
        else if (fn !== entry && !point) check(!fn.result.attrs.size);
      }
      const locals = new Map<string, Local>();
      for (const param of fn.params) {
        check(!this.symbols.has(param.name) && !pure.has(param.name));
        check(!param.attrs.size || this.both && fn === entry ||
          point && param.attrs.size === 1 && (this.stage === 'vertex'
            ? param.attrs.get('builtin') === 'vertex_index'
            : param.attrs.get('location') === '8' && typeText(param.type) === 'vec2<f32>'));
        if (param.type.name === 'ptr') {
          check(this.stage === 'fragment' && fn !== entry && !fn.attrs.size && !param.attrs.size);
          this.known(param.type.element!);
          // This narrow shape covers ANGLE's inout lighting structs and scalar
          // values. No resource, nested pointer, or runtime array can enter.
          this.proveLocalValue(param.type.element!, new Set());
        } else this.known(param.type);
        locals.set(param.name, { type: param.type });
      }
      this.scopes = [locals];
      this.calls = new Set();
      this.accessesDriverInstance = false;
      this.position = fn.body;
      this.body();
      check(this.position === fn.close);
      effects.set(fn.name, { calls: this.calls, instance: this.accessesDriverInstance });
    }
    const seen = new Set<string>(), active = new Set<string>();
    const reachable = (name: string): void => {
      check(!active.has(name) && name !== 'refralPointMain');
      if (seen.has(name)) return;
      active.add(name);
      const effect = effects.get(name)!;
      check(!effect.instance);
      for (const call of effect.calls) reachable(call);
      active.delete(name); seen.add(name);
    };
    reachable(entry.name);
    if (this.both) for (const effect of effects.values()) check(!effect.calls.has(entry.name));
  }

  private proveLocalValue(type: Type, active: Set<string>): void {
    if (scalar.test(type.name) || vector.test(type.name) || matrix.test(type.name)) return;
    if (type.name === 'array') { this.proveLocalValue(type.element!, active); return; }
    const members = this.structs.get(type.name);
    check(members && !active.has(type.name));
    active.add(type.name);
    for (const member of members) {
      check(!member.attrs.size);
      this.proveLocalValue(member.type, active);
    }
    active.delete(type.name);
  }

  private entry(): Fn {
    while (this.peek()) this.declaration();
    const selected = this.stage === 'vertex' ? this.program.vertexEntryPoint : this.program.fragmentEntryPoint;
    const entry = this.functions.get(selected);
    check(this.replacedBlock && entry && entry.attrs.has(this.stage) && entry.result);
    return entry;
  }

  private vertexInputs(inputs: Member[]): void {
    const locations = new Set<number>();
    for (const attr of this.program.attributes) {
      const columns = attr.type === 35674 ? 2 : attr.type === 35675 ? 3 : attr.type === 35676 ? 4 : 1;
      for (let i = 0; i < attr.size * columns; i++) {
        check(!this.both || !locations.has(attr.location + i));
        locations.add(attr.location + i);
      }
    }
    check(inputs.every(member => member.attrs.has('location') && !member.attrs.has('builtin') &&
      locations.delete(Number(member.attrs.get('location')))) && !locations.size);
  }

  private emit(entry: Fn, stride: number): VertexRunVariant {
    let wgsl = this.source;
    for (const { start, end, replacement } of this.edits.sort((a, b) => b.start - a.start))
      wgsl = wgsl.slice(0, start) + replacement + wgsl.slice(end);
    return Object.freeze({ wgsl, entryPoint: entry.name, stride });
  }

  build(): VertexRunVariant {
    const entry = this.entry();
    check(entry.name === 'wgslMain' && entry.params.length <= 1);
    if (entry.params.length) {
      const param = entry.params[0]!;
      check(!param.attrs.size && param.type.name === 'ANGLE_Input_Annotated');
      const members = this.structs.get(param.type.name);
      check(members);
      this.vertexInputs(members);
    } else check(!this.program.attributes.length);
    const outputs = this.structs.get(entry.result!.type.name);
    check((entry.result!.attrs.get('builtin') === 'position' && !outputs) ||
      outputs && !entry.result!.attrs.size && outputs.every(member =>
        member.attrs.get('builtin') === 'position' || member.attrs.has('location') && !member.attrs.has('builtin')));
    this.proveBodies(entry);
    const stride = this.proveLayout();
    const open = this.tokens[entry.body]!.end;
    // Accept either generated signature, including a trailing comma if present.
    const comma = entry.params.length && this.tokens[this.tokens.indexOf(entry.argsEnd) - 1]!.word !== ',' ? ', ' : '';
    this.edits.push({ start: entry.argsEnd.start, end: entry.argsEnd.start,
      replacement: `${comma}@builtin(instance_index) ${instance} : u32` },
    { start: open, end: open, replacement: `
  ${row} = ${instance};` });
    return this.emit(entry, stride);
  }

  private flatten(member: Member): Member[] {
    const fields = this.structs.get(member.type.name);
    if (!fields) return [member];
    check(!member.attrs.size);
    return fields;
  }

  proveStage() {
    const entry = this.entry();
    const output = { name: resultName, ...entry.result! };
    const inputs = entry.params.flatMap(param => this.flatten(param));
    const outputs = this.flatten(output);
    const checkIO = (members: Member[], direction: 'input' | 'output') => {
      const locations = new Map<number, Member>();
      const builtins = new Set<string>();
      let components = 0;
      for (const member of members) {
        const builtin = member.attrs.get('builtin');
        const location = member.attrs.get('location');
        const shape = typeText(member.type);
        if (builtin) {
          check(!builtins.has(builtin) && location === undefined);
          check([...member.attrs.keys()].every(key => key === 'builtin' ||
            key === 'invariant' && builtin === 'position' && direction === 'output'));
          check(builtin === 'position' && shape === 'vec4<f32>' &&
              (this.stage === 'vertex' ? direction === 'output' : direction === 'input') ||
            builtin === 'front_facing' && shape === 'bool' && this.stage === 'fragment' && direction === 'input');
          builtins.add(builtin);
        } else {
          const width = /^(?:vec([234])<(?:f32|i32|u32)>|f32|i32|u32)$/.exec(shape);
          check(width && location !== undefined && !locations.has(Number(location)) &&
            [...member.attrs.keys()].every(key => key === 'location' || key === 'interpolate' &&
              (this.stage === 'vertex' ? direction === 'output' : direction === 'input')));
          locations.set(Number(location), member);
          components += Number(width[1] ?? 1);
        }
      }
      return { locations, builtins, components };
    };
    const input = checkIO(inputs, 'input'), out = checkIO(outputs, 'output');
    if (this.stage === 'vertex') {
      this.vertexInputs(inputs);
      check(out.builtins.has('position'));
    } else {
      check(outputs.length === 1 && out.locations.has(0) && typeText(outputs[0]!.type) === 'vec4<f32>');
    }
    this.proveBodies(entry);
    return { entry, stride: this.proveLayout(), outputs, input, out };
  }

  wrap(proof: ReturnType<Module['proveStage']>, location: number): VertexRunVariant {
    const { entry, stride, outputs } = proof;
    const signature = entry.params.map(param => `${param.name}: ${typeText(param.type)}`).join(', ');
    const returnType = typeText(entry.result!.type);
    const args = entry.params.map(param => param.name).join(', ');
    const rowIO = `@location(${location}) @interpolate(flat) ${rowField}: u32`;
    this.edits.push({ start: entry.start, end: this.tokens[entry.body]!.start,
      replacement: `fn ${inner}(${signature}) -> ${returnType} ` });
    const params = entry.params.map(memberText);
    let wrapper: string;
    if (this.stage === 'vertex') {
      params.push(`@builtin(instance_index) ${instance}: u32`);
      const fields = outputs.map(memberText).concat(rowIO).join(', ');
      const values = outputs.map(member => member.name === resultName ? resultName : `${resultName}.${member.name}`);
      wrapper = `
struct ${io} { ${fields} }
@vertex fn ${entry.name}(${params.join(', ')}) -> ${io} {
  ${row} = ${instance};
  let ${resultName} = ${inner}(${args});
  return ${io}(${values.concat(instance).join(', ')});
}
`;
    } else {
      params.push(rowIO);
      wrapper = `
@fragment fn ${entry.name}(${params.join(', ')}) -> ${attrsText(entry.result!.attrs)}${returnType} {
  ${row} = ${rowField};
  return ${inner}(${args});
}
`;
    }
    this.edits.push({ start: this.source.length, end: this.source.length, replacement: wrapper });
    return this.emit(entry, stride);
  }
}

const cache = new WeakMap<LinkedProgram, VertexRunVariant | null>();

/** Optional, host-only executable. A failed proof cannot affect the installed program. */
export function buildVertexRunVariant(linked: LinkedProgram): VertexRunVariant | null {
  const cached = cache.get(linked);
  if (cached !== undefined) return cached;
  let result: VertexRunVariant | null = null;
  if (linked.success && linked.vertexUniformBufferSize) {
    try { result = new Module(linked).build(); }
    catch { /* An unknown generated shape remains on the ordinary shader. */ }
  }
  cache.set(linked, result);
  return result;
}


const twoStageCache = new WeakMap<LinkedProgram, TwoStageRunVariant | null>();

/** Certify both selected interfaces independently of the V-only executable. */
export function buildTwoStageRunVariant(linked: LinkedProgram): TwoStageRunVariant | null {
  const cached = twoStageCache.get(linked);
  if (cached !== undefined) return cached;
  let result: TwoStageRunVariant | null = null;
  if (linked.success && linked.vertexUniformBufferSize && linked.fragmentUniformBufferSize) {
    try {
      const vertex = new Module(linked, 'vertex', true);
      const fragment = new Module(linked, 'fragment', true);
      const v = vertex.proveStage(), f = fragment.proveStage();
      const interpolation = (m: Member) => {
        const mode = m.attrs.get('interpolate') ?? 'perspective';
        return mode.includes(',') ? mode : mode + (mode === 'flat' ? ', first' : ', center');
      };
      const used = new Set(v.out.locations.keys());
      for (const [location, input] of f.input.locations) {
        const output = v.out.locations.get(location);
        check(output && typeText(output.type) === typeText(input.type) && interpolation(output) === interpolation(input));
        used.add(location);
      }
      let location = 0;
      while (used.has(location)) location++;
      const fragmentReserved = Number(f.input.builtins.has('front_facing'));
      result = Object.freeze({
        vertex: vertex.wrap(v, location), fragment: fragment.wrap(f, location), location,
        locationLimit: Math.max(location, ...used) + 1,
        variables: 1 + Math.max(v.out.locations.size, f.input.locations.size + fragmentReserved),
        // Historical implementations may count each fragment builtin as a full
        // slot. Use the stricter bound when a legacy limit is exposed.
        components: 1 + Math.max(v.out.components, f.input.components + fragmentReserved * 4),
      });
    } catch { /* Keep the installed program and the independent V-only verdict. */ }
  }
  twoStageCache.set(linked, result);
  return result;
}
