import type { LinkedProgram, VertexRunVariant } from '@refral/core-api';

const uniform = 'ANGLE_defaultUniformBlock';
const block = 'ANGLE_DefaultUniformBlock';
const row = 'refralRow';
const rows = 'refralRows';
const instance = 'refralInstance';
const reserved = new Set([uniform, row, rows, instance]);
const identifier = /^[A-Za-z_][A-Za-z_0-9]*$/;
const number = /^(?:0[xX][0-9a-fA-F]+[iu]?|(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?[fiu]?)$/;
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
  if (!ok) throw new Error('Uncertified vertex record');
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
  body: number; close: number; argsEnd: Token;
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
const entryBuiltins = new Set(['position', 'vertex_index', 'instance_index']);
const assignments = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=']);
const precedence = new Map(['||', '&&', '|', '^', '&', '== !=', '< > <= >=', '<< >>', '+ -', '* / %']
  .flatMap((group, i) => group.split(' ').map(word => [word, i + 1] as const)));

function rounded(size: number, alignment: number): number {
  const result = Math.ceil(size / alignment) * alignment;
  check(Number.isSafeInteger(result));
  return result;
}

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
  private scopes: Set<string>[] = [];
  private calls = new Set<string>();
  private accessesDriverInstance = false;
  private diagnostic = false;
  private replacedBlock = false;

  private readonly program: LinkedProgram;

  constructor(program: LinkedProgram) {
    this.program = program;
    this.tokens = tokenize(program.vertexWGSL);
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
      if (name !== 'vertex' && name !== 'invariant') {
        this.expect('(');
        if (name === 'builtin') {
          value = this.name(); check(entryBuiltins.has(value));
        } else if (name === 'interpolate') {
          value = this.name();
          check(['flat', 'linear', 'perspective'].includes(value));
          if (this.eat(',')) check(['center', 'centroid', 'sample', 'first', 'either'].includes(this.name()));
        } else value = String(this.integer());
        this.expect(')');
      }
      result.set(name, value);
    }
    return result;
  }

  private type(): Type {
    const name = this.name();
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
    const attrs = this.attrs(['group', 'binding', 'vertex']);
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
        if (key === '0:0') {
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
        check(this.replacedBlock && space === 'uniform' && attrs.get('group') === '0' && attrs.get('binding') === '0');
        this.edits.push({ start, end, replacement: `@group(0) @binding(0) var<storage, read> ${rows} : array<${block}>;\nvar<private> ${row} : u32;` });
      }
      this.globals.set(name, { type, space });
    } else if (this.eat('fn')) {
      check(!attrs.size || (attrs.size === 1 && attrs.has('vertex')));
      const name = this.name(); this.unique(name);
      this.expect('(');
      const params: Member[] = [];
      while (this.peek() !== ')') {
        const member = this.member(this.attrs(['location', 'builtin']));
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
      this.functions.set(name, { name, params, attrs, body, close: this.position, argsEnd, ...(result ? { result } : {}) });
    } else check(false);
  }

  private known(type: Type): void {
    check(scalar.test(type.name) || vector.test(type.name) || matrix.test(type.name) || resource.test(type.name)
      || type.name === 'array' || type.name === 'sampler' || this.structs.has(type.name));
    if (type.element) this.known(type.element);
  }

  // Returns whether the expression is a writable reference. Parentheses and
  // member/index selection preserve that property, operations and calls do not.
  private expression(minimum = 1, constant = false): boolean {
    let writable = false;
    if (this.eat('!') || this.eat('~') || this.eat('-')) this.expression(11, constant);
    else if (this.eat('(')) { writable = this.expression(1, constant); this.expect(')'); }
    else {
      const token = this.take();
      const word = token.word;
      if (!number.test(word) && word !== 'true' && word !== 'false') {
        check(identifier.test(word));
        const local = this.scopes.some(scope => scope.has(word));
        const global = this.globals.get(word);
        const constructor = scalar.test(word) || vector.test(word) || matrix.test(word) || word === 'array' || this.structs.has(word);
        if (!local && (vector.test(word) || matrix.test(word) || word === 'array' || word === 'bitcast') && this.peek() === '<') {
          this.expect('<'); this.known(this.type());
          if (word === 'array') { this.expect(','); this.integer(); }
          this.expect('>'); check(this.peek() === '(');
        }
        if (this.eat('(')) {
          check(!local && !global && (constructor || word === 'bitcast' ||
            !constant && (pure.has(word) || this.functions.has(word))));
          if (this.functions.has(word)) this.calls.add(word);
          while (!this.eat(')')) {
            this.expression(1, constant);
            if (!this.eat(',')) { this.expect(')'); break; }
          }
        } else {
          check(!constant && (local || global));
          writable = local || global?.space === 'private';
          if (word === uniform) this.edits.push({ start: token.start, end: token.end, replacement: `${rows}[${row}]` });
        }
      }
    }
    while (true) {
      if (this.eat('.')) {
        const member = this.name();
        check(this.fields.has(member) || /^[xyzw]{1,4}$|^[rgba]{1,4}$/.test(member));
        if (member === 'baseInstance' || member === 'acbBufferOffsets') this.accessesDriverInstance = true;
        continue;
      }
      if (this.eat('[')) {
        this.expression(1, constant); this.expect(']'); continue;
      }
      const next = this.peek();
      const shift = (next === '<' || next === '>') && this.peek(1) === next &&
        this.tokens[this.position]!.end === this.tokens[this.position + 1]!.start;
      const level = precedence.get(shift ? next + next : next) ?? 0;
      if (level < minimum) return writable;
      this.position += shift ? 2 : 1;
      this.expression(level + 1, constant);
      writable = false;
    }
  }

  private statement(simple = false): void {
    const word = this.peek();
    if (word === 'var' || word === 'let' || word === 'const') {
      this.take();
      const name = this.name();
      check(!this.symbols.has(name) && !pure.has(name) && !this.scopes.some(scope => scope.has(name)));
      if (this.eat(':')) this.known(this.type());
      if (this.eat('=')) this.expression();
      this.scopes.at(-1)!.add(name);
      if (!simple) this.expect(';');
    } else if (simple) {
      const writable = this.expression();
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
      this.scopes.push(new Set());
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
    this.scopes.push(new Set());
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
    check(stride === this.program.vertexUniformBufferSize && stride > 0 && stride % 4 === 0 && stride <= 256 * 1024);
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
      if (leaf.vertexOffset === null) continue;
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
      check(offset === leaf.vertexOffset);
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

  build(): VertexRunVariant {
    while (this.peek()) this.declaration();
    check(this.replacedBlock && this.program.vertexEntryPoint === 'wgslMain');
    const entry = this.functions.get('wgslMain');
    check(entry && entry.attrs.has('vertex') && entry.result && entry.params.length <= 1);
    if (entry.params.length) {
      const param = entry.params[0]!;
      check(!param.attrs.size && param.type.name === 'ANGLE_Input_Annotated');
      const members = this.structs.get(param.type.name);
      check(members && members.every(member => member.attrs.has('location') && !member.attrs.has('builtin')));
      const locations = new Set<number>();
      for (const attr of this.program.attributes) {
        const columns = attr.type === 35674 ? 2 : attr.type === 35675 ? 3 : attr.type === 35676 ? 4 : 1;
        for (let i = 0; i < attr.size * columns; i++) locations.add(attr.location + i);
      }
      check(members.every(member => locations.delete(Number(member.attrs.get('location')))) && !locations.size);
    } else check(!this.program.attributes.length);
    const outputs = this.structs.get(entry.result.type.name);
    check((entry.result.attrs.get('builtin') === 'position' && !outputs) ||
      outputs && !entry.result.attrs.size && outputs.every(member =>
        member.attrs.get('builtin') === 'position' || member.attrs.has('location') && !member.attrs.has('builtin')));
    for (const members of this.structs.values()) for (const member of members) this.known(member.type);
    for (const global of this.globals.values()) this.known(global.type);
    const effects = new Map<string, { calls: Set<string>; instance: boolean }>();
    for (const fn of this.functions.values()) {
      const point = fn.name === 'refralPointMain';
      check(!fn.attrs.size || fn === entry || point);
      check(!fn.result?.attrs.has('builtin') || fn.result.attrs.get('builtin') === 'position');
      if (fn.result) this.known(fn.result.type);
      const locals = new Set<string>();
      for (const param of fn.params) {
        check(!this.symbols.has(param.name) && !pure.has(param.name));
        check(!param.attrs.size || point && param.attrs.size === 1 && param.attrs.get('builtin') === 'vertex_index');
        this.known(param.type); locals.add(param.name);
      }
      this.scopes = [locals];
      this.calls = new Set();
      this.accessesDriverInstance = false;
      this.position = fn.body;
      this.body();
      check(this.position === fn.close);
      effects.set(fn.name, { calls: this.calls, instance: this.accessesDriverInstance });
    }
    const seen = new Set<string>();
    const reachable = (name: string): void => {
      if (seen.has(name)) return;
      check(name !== 'refralPointMain');
      seen.add(name);
      const effect = effects.get(name)!;
      check(!effect.instance);
      for (const call of effect.calls) reachable(call);
    };
    reachable(entry.name);
    const stride = this.proveLayout();
    const open = this.tokens[entry.body]!.end;
    // Accept either generated signature, including a trailing comma if present.
    const comma = entry.params.length && this.tokens[this.tokens.indexOf(entry.argsEnd) - 1]!.word !== ',' ? ', ' : '';
    this.edits.push({ start: entry.argsEnd.start, end: entry.argsEnd.start,
      replacement: `${comma}@builtin(instance_index) ${instance} : u32` },
    { start: open, end: open, replacement: `\n  ${row} = ${instance};` });
    let wgsl = this.program.vertexWGSL;
    for (const { start, end, replacement } of this.edits.sort((a, b) => b.start - a.start))
      wgsl = wgsl.slice(0, start) + replacement + wgsl.slice(end);
    return Object.freeze({ wgsl, entryPoint: entry.name, stride });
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
