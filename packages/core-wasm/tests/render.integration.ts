import { checkSrgbTextureState } from '../../../tests/core/srgb-textures';
import { checkFloatTextureStorage } from '../../../tests/core/float-textures';
import { checkVertexArrayOwnership } from '../../../tests/core/vertex-arrays';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CUBE_FACES, GL, ExecutionResources } from '@refral/core-api';
import type {
  BufferHandle,
  CompiledShader,
  CompilerRegistry,
  DrawingCore,
  DrawOperation,
  LinkedProgram,
  LogicalHandle,
  SemanticHost,
  ResourceOperation,
  ContextAttributes,
  VertexArrayHandle,
  ReadPixelsRequest,
  DomTextureUploadRequest,
  PixelUpload,
} from '@refral/core-api';
import { createRustDrawingCoreFromModule, prepareRustDrawingCores } from '../src/render';
import { checkHintAndLineWidth, checkOffsetAndSampleState } from '../../../tests/core/raster-queries';
import { checkMatrixColumnDraws, checkPrimitiveDraws } from '../../../tests/core/primitive-draw-contract';
import { runBufferCoreContract } from '../../../tests/core/buffer-contract';
import { observeBatchDraws } from './batch-replies';

let module: WebAssembly.Module;
const expectGeometryReferences = process.env.REFRAL_WASM_TEST_LEGACY_GEOMETRY !== '1';
beforeAll(async () => {
  module = await WebAssembly.compile(
    await readFile(
      new URL(
        process.env.REFRAL_WASM_TEST_PATH ?? '../../../artifacts/core-wasm/refral_core.wasm',
        import.meta.url,
      ),
    ),
  );
});

function setup(
  contextId = 1,
  maxBufferBytes = 1024 * 1024,
  dimensionLimit = 4096,
  attributes: ContextAttributes = { alpha: true, depth: true },
  prepared?: ReturnType<typeof prepareRustDrawingCores>,
  finishBorrowedDraws?: () => void,
) {
  let nextId = 1;
  let linkSuccess = true;
  let layout: Partial<LinkedProgram> = {};
  const executables = new Map<number, LinkedProgram>();
  const compile = vi.fn((source: string, stage: 'vertex' | 'fragment') => {
    const result: CompiledShader = {
      source,
      stage,
      version: 1,
      success: true,
      log: '',
      wgsl: '',
      attributes: [],
      uniforms: [],
      varyings: [],
      outputs: [],
      uniformBufferSize: 0,
    };
    return { artifactId: nextId++, result };
  });
  const compiler: CompilerRegistry = {
    compile,
    link() {
      const artifactId = nextId++;
      const result: LinkedProgram = {
        success: linkSuccess,
        log: linkSuccess ? '' : 'link failure',
        vertexWGSL: '',
        fragmentWGSL: '',
        vertexEntryPoint: 'main',
        fragmentEntryPoint: 'main',
        attributes: [{ name: 'a_position', type: GL.FLOAT_VEC2, size: 1, location: 0 }],
        uniforms: [
          {
            name: 'u_color',
            type: GL.FLOAT_VEC4,
            size: 1,
            vertexOffset: null,
            fragmentOffset: 0,
            arrayStride: 0,
            matrixStride: 0,
          },
        ],
        samplers: [],
        vertexUniformBufferSize: 0,
        fragmentUniformBufferSize: 16,
        driverUniformBufferSize: 32,
        ...layout,
      };
      executables.set(artifactId, result);
      return { artifactId, result };
    },
    executable(id) {
      const value = executables.get(id);
      if (!value) throw new Error(`missing artifact ${id}`);
      return value;
    },
    translatedShaderSource: () => '',
    release(ids) {
      for (const id of ids) executables.delete(id);
    },
    dispose() {
      executables.clear();
    },
  };
  const draws: DrawOperation[] = [];
  const events: string[] = [];
  const host: SemanticHost = {
    limits: { maxTextureDimension2D: dimensionLimit, maxBufferSize: maxBufferBytes },
    draw: vi.fn((draw) => {
      draws.push(draw);
      events.push('draw');
    }),
    clear: vi.fn(() => {
      events.push('clear');
    }),
    flush: vi.fn(), finish: vi.fn(),
    ...finishBorrowedDraws && { finishBorrowedDraws },
    replaceStorage: vi.fn(),
    retireStorage: vi.fn(),
    retireDepth: vi.fn(),
  };
  const resources = new ExecutionResources(contextId, host);
  const operations: ResourceOperation[] = [];
  const apply = resources.apply.bind(resources);
  vi.spyOn(resources, 'apply').mockImplementation((operation) => {
    operations.push(operation);
    events.push(operation.kind);
    apply(operation);
  });
  const surface = { width: 16, height: 16 };
  const makeCore = prepared ?? createRustDrawingCoreFromModule.bind(null, module);
  const core = makeCore(
    {
      contextId,
      maxBufferBytes,
      surface,
      attributes,
      profile: {
        vertexAttributes: 8,
        vertexUniformVectors: 128,
        fragmentUniformVectors: 64,
        varyingVectors: 8,
        vertexTextureUnits: 8,
        fragmentTextureUnits: 8,
        combinedTextureUnits: 8,
      },
    },
    { compiler, host, resources },
  );
  return {
    core,
    host,
    draws,
    resources,
    compiler,
    operations,
    events,
    surface,
    compile,
    setLayout(value: Partial<LinkedProgram>) {
      layout = value;
    },
    failLink: () => {
      linkSuccess = false;
    },
    succeedLink: () => {
      linkSuccess = true;
    },
  };
}
it('selects the available transport per context and drains on a synchronous query', () => {
  const { core } = setup();
  const hasBatch = WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run');
  const stats = () => core.invoke('commandBatchStatsForTesting', []);
  try {
    core.invoke('viewport', [1, 2, 3, 4]);
    if (hasBatch) expect(stats()).toMatchObject({ commands: 1, batches: 0 });
    else expect(stats()).toBeNull();
    expect(core.invoke('getParameter', [GL.VIEWPORT])).toEqual(new Int32Array([1, 2, 3, 4]));
    if (hasBatch) expect(stats()).toMatchObject({ batches: 1 });
    expect(core.getError()).toBe(GL.NO_ERROR);
  } finally { core.dispose(); }
});

it('isolates packed Rust states during alternating access, compiler reentry, exceptions and disposal', () => {
  const instances = vi.spyOn(WebAssembly, 'Instance');
  try {
    const factory = prepareRustDrawingCores(module);
    const other = prepareRustDrawingCores(module);
    const make = (id: number, source = factory) => setup(id, 1024, 128, undefined, source);
    const a = make(15), b = make(16), separate = make(15, other);
    expect(instances).toHaveBeenCalledTimes(2);
    function buffer(core: DrawingCore, byte: number) {
      const handle = core.createBuffer()!;
      core.bindBuffer(GL.ARRAY_BUFFER, handle);
      core.bufferData(GL.ARRAY_BUFFER, new Uint8Array([byte]), GL.STATIC_DRAW);
      return handle;
    }
    const first = buffer(a.core, 8), second = buffer(b.core, 9), isolated = buffer(separate.core, 10);
    expect(first.slot).toBe(second.slot);
    expect(first).toEqual(isolated);
    expect([...a.core.inspectBuffer(first)!.data]).toEqual([8]);
    expect([...separate.core.inspectBuffer(isolated)!.data]).toEqual([10]);
    a.core.bindBuffer(GL.ARRAY_BUFFER, second);
    expect(a.core.getError()).toBe(GL.INVALID_OPERATION);
    expect(b.core.getError()).toBe(GL.NO_ERROR);

    const shader = a.core.invoke('createShader', [GL.VERTEX_SHADER]) as LogicalHandle;
    const original = a.compile.getMockImplementation()!;
    a.compile.mockImplementationOnce((source, stage) => {
      expect([...b.core.inspectBuffer(second)!.data]).toEqual([9]);
      return original(source, stage);
    });
    a.core.invoke('compileShader', [shader]);
    expect(a.core.invoke('getShaderParameter', [shader, GL.COMPILE_STATUS])).toBe(true);
    a.compile.mockImplementationOnce(() => {
      b.core.bindBuffer(0, second);
      throw new Error('compiler interrupted');
    });
    expect(() => a.core.invoke('compileShader', [shader])).toThrow('compiler interrupted');
    expect(a.core.getError()).toBe(GL.NO_ERROR);
    expect(b.core.getError()).toBe(GL.INVALID_ENUM);
    a.core.dispose();
    expect(a.core.isContextLost()).toBe(true);
    expect(b.core.isContextLost()).toBe(false);
    expect([...b.core.inspectBuffer(second)!.data]).toEqual([9]);
    expect([...separate.core.inspectBuffer(isolated)!.data]).toEqual([10]);
    b.core.dispose();
    separate.core.dispose();
  } finally { instances.mockRestore(); }
});

function scene(core: DrawingCore) {
  const vertex = core.invoke('createShader', [GL.VERTEX_SHADER]) as LogicalHandle;
  const fragment = core.invoke('createShader', [GL.FRAGMENT_SHADER]) as LogicalHandle;
  core.invoke('compileShader', [vertex]);
  core.invoke('compileShader', [fragment]);
  const program = core.invoke('createProgram', []) as LogicalHandle;
  core.invoke('attachShader', [program, vertex]);
  core.invoke('attachShader', [program, fragment]);
  core.invoke('linkProgram', [program]);
  core.invoke('useProgram', [program]);
  const location = core.invoke('getUniformLocation', [program, 'u_color']) as LogicalHandle;
  const buffer = core.createBuffer()!;
  core.bindBuffer(GL.ARRAY_BUFFER, buffer);
  core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24), GL.STATIC_DRAW);
  core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
  core.invoke('enableVertexAttribArray', [0]);
  return { vertex, fragment, program, location, buffer };
}
function stateBatchAvailable() {
  return WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_state_opcodes');
}

function batchStats(core: DrawingCore) {
  return core.invoke('commandBatchStatsForTesting', []) as { commands: number; batches: number };
}

describe('actual Rust FIFO state setup', () => {
  it('replays every raster setter, preserving signed values, masks, clamps and errors', () => {
    const { core } = setup();
    const invoke = (op: string, ...args: unknown[]) => core.invoke(op, args);
    const param = (pname: number) => invoke('getParameter', pname);
    const invalidEnum = 0xffff_ffff;
    const cases = [
      ['colorMask', [false, true, false, true], GL.COLOR_WRITEMASK, [false, true, false, true]],
      ['depthMask', [false], GL.DEPTH_WRITEMASK, false],
      ['depthFunc', [GL.GEQUAL], GL.DEPTH_FUNC, GL.GEQUAL, [invalidEnum]],
      ['blendFunc', [GL.SRC_ALPHA, GL.ONE_MINUS_SRC_ALPHA], GL.BLEND_DST_ALPHA, GL.ONE_MINUS_SRC_ALPHA, [invalidEnum, GL.ZERO]],
      ['blendFuncSeparate', [GL.SRC_ALPHA, GL.ONE, GL.ZERO, GL.ONE], GL.BLEND_SRC_ALPHA, GL.ZERO, [GL.ONE, invalidEnum, GL.ONE, GL.ZERO]],
      ['blendEquation', [GL.FUNC_SUBTRACT], GL.BLEND_EQUATION_ALPHA, GL.FUNC_SUBTRACT, [invalidEnum]],
      ['blendEquationSeparate', [GL.FUNC_REVERSE_SUBTRACT, GL.FUNC_ADD], GL.BLEND_EQUATION_RGB, GL.FUNC_REVERSE_SUBTRACT, [GL.FUNC_ADD, invalidEnum]],
      ['cullFace', [GL.FRONT], GL.CULL_FACE_MODE, GL.FRONT, [invalidEnum]],
      ['clearColor', [-1, 0.25, 0.5, 2], GL.COLOR_CLEAR_VALUE, new Float32Array([0, 0.25, 0.5, 1])],
      ['clearDepth', [-2], GL.DEPTH_CLEAR_VALUE, 0],
      ['clearStencil', [-13], GL.STENCIL_CLEAR_VALUE, -13],
      ['blendColor', [0.25, 0.5, 0.75, 2], GL.BLEND_COLOR, new Float32Array([0.25, 0.5, 0.75, 1])],
      ['polygonOffset', [0.5, -2], GL.POLYGON_OFFSET_UNITS, -2],
      ['stencilFunc', [GL.EQUAL, -7, 0x8000_0001], GL.STENCIL_REF, -7, [invalidEnum, 0, 0]],
      ['stencilFuncSeparate', [GL.BACK, GL.LESS, 17, 0x8000_0002], GL.STENCIL_BACK_VALUE_MASK, 0x8000_0002, [invalidEnum, GL.LESS, 0, 0]],
      ['stencilMask', [0xf000_000f], GL.STENCIL_BACK_WRITEMASK, 0xf000_000f],
      ['stencilMaskSeparate', [GL.FRONT, 7], GL.STENCIL_WRITEMASK, 7, [invalidEnum, 0]],
      ['stencilOp', [GL.REPLACE, GL.INVERT, GL.INCR], GL.STENCIL_PASS_DEPTH_FAIL, GL.INVERT, [invalidEnum, GL.KEEP, GL.KEEP]],
      ['stencilOpSeparate', [GL.BACK, GL.DECR, GL.INCR_WRAP, GL.DECR_WRAP], GL.STENCIL_BACK_PASS_DEPTH_PASS, GL.DECR_WRAP, [GL.BACK, GL.KEEP, GL.KEEP, invalidEnum]],
    ] as const;
    try {
      for (const [op, args, pname, expected, invalid] of cases) {
        const before = batchStats(core);
        invoke(op, ...args);
        if (invalid) invoke(op, ...invalid);
        if (stateBatchAvailable()) {
          expect(batchStats(core)).toMatchObject({ commands: before.commands + (invalid ? 2 : 1), batches: before.batches });
        }
        expect(param(pname), op).toEqual(expected);
        expect(core.getError(), op).toBe(invalid ? GL.INVALID_ENUM : GL.NO_ERROR);
        expect(core.getError()).toBe(GL.NO_ERROR);
      }
      expect(param(GL.STENCIL_BACK_REF)).toBe(17);
      expect(param(GL.STENCIL_VALUE_MASK)).toBe(0x8000_0001);
      expect(param(GL.STENCIL_BACK_WRITEMASK)).toBe(0xf000_000f);
      invoke('depthRange', 0.25, 0.75);
      invoke('depthRange', 0.75, 0.25);
      expect(param(GL.DEPTH_RANGE)).toEqual(new Float32Array([0.25, 0.75]));
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      invoke('blendFunc', GL.CONSTANT_COLOR, GL.CONSTANT_ALPHA);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });

  it('drains before binding observations, uploads, object operations and context loss', () => {
    const { core, draws } = setup();
    const first = core.createBuffer()!;
    const second = core.createBuffer()!;
    const other = setup(2);
    try {
      core.bindBuffer(GL.ARRAY_BUFFER, first);
      expect(core.getBinding(GL.ARRAY_BUFFER_BINDING)).toEqual(first);
      core.bindBuffer(GL.ARRAY_BUFFER, second);
      expect(core.isBuffer(second)).toBe(true);
      core.bindBuffer(GL.ARRAY_BUFFER, first);
      core.bufferData(GL.ARRAY_BUFFER, new Uint8Array([1, 2, 3, 4]), GL.STATIC_DRAW);
      core.bindBuffer(GL.ARRAY_BUFFER, second);
      core.bufferData(GL.ARRAY_BUFFER, 8, GL.DYNAMIC_DRAW);
      core.bindBuffer(GL.ARRAY_BUFFER, first);
      expect(core.getBufferParameter(GL.ARRAY_BUFFER, GL.BUFFER_SIZE)).toBe(4);
      core.bindBuffer(GL.ARRAY_BUFFER, second);
      const caller = new Uint8Array([5, 6]);
      core.bufferSubData(GL.ARRAY_BUFFER, 2, caller);
      caller.fill(0);
      core.bindBuffer(GL.ARRAY_BUFFER, null);
      expect(core.inspectBuffer(second)?.data).toEqual(new Uint8Array([0, 0, 5, 6, 0, 0, 0, 0]));
      expect(core.getBinding(GL.ARRAY_BUFFER_BINDING)).toBeNull();
      core.bindBuffer(GL.ARRAY_BUFFER, first);
      expect(core.invoke('getParameter', [GL.MAX_VERTEX_ATTRIBS])).toBeGreaterThan(0);
      expect(core.getBinding(GL.ARRAY_BUFFER_BINDING)).toEqual(first);
      core.bindBuffer(GL.ARRAY_BUFFER, second);
      core.deleteBuffer(second);
      core.bindBuffer(0, second);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      core.bindBuffer(0, null);
      core.bindBuffer(0, other.core.createBuffer()!);
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      for (const bad of [{ ...first, slot: first.slot + 0x1_0000_0000 }, { ...first, kind: 'texture' }]) {
        core.bindBuffer(GL.ARRAY_BUFFER, bad as BufferHandle);
        expect(core.getError()).toBe(GL.INVALID_OPERATION);
      }
      expect(core.getError()).toBe(GL.NO_ERROR);
      scene(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.invoke('depthFunc', [0xffff_ffff]);
      expect(core.markLost()).toBe(true);
      expect(draws).toHaveLength(1);
      expect(core.isContextLost()).toBe(true);
      core.bindBuffer(GL.ARRAY_BUFFER, first);
      core.invoke('activeTexture', [0]);
      expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(core.getBinding(GL.ARRAY_BUFFER_BINDING)).toBeNull();
    } finally { core.dispose(); other.core.dispose(); }
  });

  it('retains attribute descriptor values and exact validation order without narrowing offsets', () => {
    const { core } = setup();
    const buffer = core.createBuffer()!;
    const set = (...args: unknown[]) => core.invoke('vertexAttribPointer', args);
    const attrib = (parameter: number) => core.invoke('getVertexAttrib', [0, parameter]);
    const offset = () => core.invoke('getVertexAttribOffset', [0, GL.VERTEX_ATTRIB_ARRAY_POINTER]);
    try {
      core.bindBuffer(GL.ARRAY_BUFFER, buffer);
      set(0, 2, GL.SHORT, true, 8, 2);
      core.invoke('enableVertexAttribArray', [0]);
      expect(attrib(GL.VERTEX_ATTRIB_ARRAY_ENABLED)).toBe(true);
      expect(attrib(GL.VERTEX_ATTRIB_ARRAY_NORMALIZED)).toBe(true);
      expect(attrib(GL.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING)).toEqual(buffer);
      expect(attrib(GL.VERTEX_ATTRIB_ARRAY_STRIDE)).toBe(8);
      expect(offset()).toBe(2);
      core.invoke('disableVertexAttribArray', [0]);
      expect(attrib(GL.VERTEX_ATTRIB_ARRAY_ENABLED)).toBe(false);
      core.invoke('enableVertexAttribArray', [0xffff_ffff]);
      core.invoke('disableVertexAttribArray', [0xffff_ffff]);
      set(0, 2, 0xffff_ffff, false, -1, -1);
      set(0, 2, 0xffff_ffff, false, 16, 0);
      set(0, 2, GL.FLOAT, false, 16, 0x1_0000_0002);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(offset()).toBe(2);
      core.bindBuffer(GL.ARRAY_BUFFER, null);
      set(0, 2, GL.FLOAT, false, 0, 0x1_0000_0000);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(offset()).toBe(2);
    } finally { core.dispose(); }
  });

  it('validates texture and framebuffer targets, active units, and full object identity', () => {
    const { core } = setup();
    const { core: foreign } = setup(2);
    const bind = (op: string, target: number, value: unknown) => core.invoke(op, [target, value]);
    const query = (pname: number) => core.invoke('getParameter', [pname]);
    try {
      const tex = core.invoke('createTexture', []);
      core.invoke('activeTexture', [GL.TEXTURE0 + 1]);
      bind('bindTexture', GL.TEXTURE_2D, tex);
      expect(query(GL.ACTIVE_TEXTURE)).toBe(GL.TEXTURE0 + 1);
      expect(query(GL.TEXTURE_BINDING_2D)).toEqual(tex);
      core.invoke('activeTexture', [GL.TEXTURE0]);
      core.invoke('activeTexture', [0xffff_ffff]);
      expect(query(GL.TEXTURE_BINDING_2D)).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      bind('bindTexture', GL.TEXTURE_CUBE_MAP, tex);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      for (const [kind, target, pname] of [
        ['Texture', GL.TEXTURE_2D, GL.TEXTURE_BINDING_2D],
        ['Framebuffer', GL.FRAMEBUFFER, GL.FRAMEBUFFER_BINDING],
      ] as const) {
        const op = 'bind' + kind;
        const handle = core.invoke('create' + kind, []) as LogicalHandle;
        const outside = foreign.invoke('create' + kind, []);
        bind(op, 0, null);
        expect(core.getError()).toBe(GL.INVALID_ENUM);
        bind(op, target, handle);
        expect(query(pname)).toEqual(handle);
        for (const invalid of [outside, { ...handle, kind: 'buffer' }]) {
          bind(op, 0, invalid);
          expect(core.getError()).toBe(GL.INVALID_OPERATION);
          expect(query(pname)).toEqual(handle);
        }
        bind(op, target, null);
        expect(query(pname)).toBeNull();
        bind(op, target, handle);
        core.invoke('delete' + kind, [handle]);
        const replacement = core.invoke('create' + kind, []);
        bind(op, target, handle);
        expect(core.getError()).toBe(GL.INVALID_OPERATION);
        expect(query(pname)).toBeNull();
        bind(op, target, replacement);
        expect(query(pname)).toEqual(replacement);
      }
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); foreign.dispose(); }
  });

  it('keeps retired VAO buffer bytes through reply consumption and nested drains', () => {
    const { core, draws, host } = setup();
    try {
      scene(core);
      core.invoke('enableVertexArrayObjects', []);
      const vao = core.invoke('createVertexArrayOES', []);
      const old = core.createBuffer()!;
      const replacement = core.createBuffer()!;
      const indices = core.createBuffer()!;
      const nextIndices = core.createBuffer()!;
      const pointer = () => core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
      const bindData = (buffer: BufferHandle, bytes: Uint8Array, target: number = GL.ARRAY_BUFFER) => {
        core.bindBuffer(target, buffer);
        core.bufferData(target, bytes, GL.STATIC_DRAW);
      };
      bindData(old, new Uint8Array(24).fill(23));
      bindData(replacement, new Uint8Array(24).fill(42));
      core.invoke('bindVertexArrayOES', [vao]);
      core.bindBuffer(GL.ARRAY_BUFFER, old);
      pointer();
      core.invoke('enableVertexAttribArray', [0]);
      bindData(indices, new Uint8Array([0, 1, 2]), GL.ELEMENT_ARRAY_BUFFER);
      bindData(nextIndices, new Uint8Array([2, 1, 0]), GL.ELEMENT_ARRAY_BUFFER);
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, indices);
      core.invoke('bindVertexArrayOES', [null]);
      core.deleteBuffer(old);
      core.deleteBuffer(indices);
      const record = vi.mocked(host.draw).getMockImplementation()!;
      vi.mocked(host.draw).mockImplementationOnce(op => {
        record(op);
        core.invoke('depthMask', [false]);
        expect(core.getError()).toBe(GL.NO_ERROR);
      });
      const draw = () => core.invoke('drawElements', [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, 0]);
      // First draw uses the default VAO and does not resolve either retired buffer.
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, nextIndices);
      draw();
      core.invoke('bindVertexArrayOES', [vao]);
      draw();
      core.bindBuffer(GL.ARRAY_BUFFER, replacement);
      pointer();
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, nextIndices);
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(draws.map(d => d.attributes[0].data?.[0])).toEqual([0, 23, 42]);
      expect(draws.map(d => [...d.indices!.data])).toEqual([[2, 1, 0], [0, 1, 2], [2, 1, 0]]);
      expect(core.createBuffer()).toMatchObject({ slot: old.slot, generation: old.generation + 1 });
      expect(core.createBuffer()).toMatchObject({ slot: indices.slot, generation: indices.generation + 1 });
    } finally { core.dispose(); }
  });
});

describe('actual Rust drawing Wasm', () => {
  it.each([false, true])('retains exact raster snapshots through batch changes and drains (legacy=%s)', (legacy) => {
    const { state: { core, draws }, batches } = observeBatchDraws(() => setup(), { legacy });
    try {
      scene(core);
      const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      draw();
      draw();
      core.invoke('viewport', [2, 1, 8, 9]);
      draw();
      core.invoke('enable', [GL.DEPTH_TEST]);
      draw();
      core.invoke('enable', [GL.BLEND]);
      draw();
      core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
      draw();
      core.getError();
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(draws.map(d => [d.state.viewport, d.state.depthTest, d.state.blend])).toEqual([
        [[0, 0, 16, 16], false, false], [[0, 0, 16, 16], false, false],
        [[2, 1, 8, 9], false, false], [[2, 1, 8, 9], true, false],
        [[2, 1, 8, 9], true, true], [[2, 1, 8, 9], true, true], [[2, 1, 8, 9], true, true],
      ]);
      const exports = WebAssembly.Module.exports(module).map(entry => entry.name);
      if (exports.includes('rf_batch_run')) {
        const compact = !legacy && exports.includes('rf_batch_run_compact');
        expect(batches.map(b => b.compact)).toEqual([compact, compact]);
        if (compact) {
          expect(batches.map(b => b.tags.map(tag => Boolean(tag & 0x100)))).toEqual([
            [false, true, false, false, false, true], [false],
          ]);
        } else {
          expect(batches.map(b => b.tags)).toEqual([[8, 8, 8, 8, 8, 8], [8]]);
        }
      }
    } finally { core.dispose(); }
  });

  for (const supported of [undefined, 7]) {
    it(`negotiates active fragment bytes and starts each drain with full bytes (mask ${supported ?? 15})`, () => {
      const { state: { core, draws, setLayout }, batches } = observeBatchDraws(() => setup(), { supported });
      try {
        setLayout({ vertexUniformBufferSize: 16, uniforms: [
          { name: 'red', type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: 0, arrayStride: 0, matrixStride: 0 },
          { name: 'vertex', type: GL.FLOAT, size: 1, vertexOffset: 4, fragmentOffset: null, arrayStride: 0, matrixStride: 0 },
        ], samplers: [
          { name: 'sampler', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 },
        ] });
        const { program } = scene(core);
        const second = scene(core).program;
        setLayout({ uniforms: [], fragmentUniformBufferSize: 0 });
        const absent = scene(core).program;
        core.invoke('useProgram', [program]);
        const red = core.invoke('getUniformLocation', [program, 'red']);
        const vertex = core.invoke('getUniformLocation', [program, 'vertex']);
        const sampler = core.invoke('getUniformLocation', [program, 'sampler']);
        const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
        const scalar = (op: string, location: unknown, value: number) => core.invoke(op, [location, value]);
        scalar('uniform1f', red, 0.25);
        draw();
        scalar('uniform1f', vertex, 2);
        scalar('uniform1i', sampler, 1);
        scalar('uniform1f', null, 1);
        scalar('uniform1i', red, 1); // Rejected setter, but the following draw still executes.
        draw();
        scalar('uniform1f', red, 0.25);
        draw();
        draw();
        scalar('uniform1f', red, 0.75);
        draw();
        draw();
        expect(core.getError()).toBe(GL.INVALID_OPERATION);
        draw();
        draw();
        core.invoke('flush', []);
        core.invoke('useProgram', [second]);
        draw();
        core.invoke('useProgram', [program]);
        draw();
        core.invoke('useProgram', [absent]);
        draw();
        draw();
        core.invoke('useProgram', [program]);
        draw();
        draw();
        expect(core.getError()).toBe(GL.NO_ERROR);
        const canReuse = supported === undefined && process.env.REFRAL_WASM_TEST_LEGACY_FRAGMENT !== '1';
        const expectedHits = [false, true, false, true, false, true, false, true,
          false, false, false, false, false, true].map(hit => hit && canReuse);
        expect(batches.flatMap(b => b.tags.map(tag => Boolean(tag & 0x800)))).toEqual(expectedHits);
        expect(batches.every(b => !(b.tags[0]! & 0x800))).toBe(true);
        expect(draws.map(d => d.fragmentUniformUnchanged)).toEqual(expectedHits);
        expect(draws.map(({ fragmentUniforms: b }) => b.byteLength
          ? new DataView(b.buffer, b.byteOffset).getFloat32(0, true) : null)).toEqual([
          0.25, 0.25, 0.25, 0.25, 0.75, 0.75, 0.75, 0.75, 0, 0.75, null, null, 0.75, 0.75,
        ]);
        expect(draws[1]!.fragmentUniforms === draws[0]!.fragmentUniforms).toBe(canReuse);
        expect(draws[6]!.fragmentUniforms).not.toBe(draws[5]!.fragmentUniforms);
      } finally { core.dispose(); }
    });
  }

  it('decodes the outer fragment reference after a nested drain without reusing inner host staging', () => {
    const { state: { core, host, draws }, batches } = observeBatchDraws(() => setup());
    try {
      const { location: color } = scene(core);
      const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      const colorize = (r: number) => core.invoke('uniform4f', [color, r, 0, 0, 1]);
      const record = vi.mocked(host.draw).getMockImplementation()!;
      vi.mocked(host.draw).mockImplementationOnce(op => {
        record(op);
        colorize(0.75);
        draw();
        draw();
        core.invoke('flush', []);
      });
      colorize(0.25);
      draw();
      draw();
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      const active = process.env.REFRAL_WASM_TEST_LEGACY_FRAGMENT !== '1';
      expect(batches.map(b => b.tags.map(tag => Boolean(tag & 0x800)))).toEqual([[false, active, active], [false, active]]);
      expect(draws.map(d => d.fragmentUniformUnchanged)).toEqual([false, false, active, false, active]);
      expect(draws.map(({ fragmentUniforms: b }) => new DataView(b.buffer, b.byteOffset).getFloat32(0, true)))
        .toEqual([0.25, 0.75, 0.75, 0.25, 0.25]);
    } finally { core.dispose(); }
  });

  it('rejects a fragment reference before the first draw of a fresh batch', ({ skip }) => {
    if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact')) skip();
    const { state: { core, draws } } = observeBatchDraws(() => setup(), { editTag: tag => tag | 0x800 });
    try {
      scene(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(() => core.getError()).toThrow(/fragment uniform reference/i);
      expect(draws).toHaveLength(0);
    } finally { core.dispose(); }
  });

  it('resolves the rest of a draw batch after a host callback drains the same core', ({ skip }) => {
    if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run')) skip();
    const { core, host, draws } = setup();
    try {
      scene(core);
      const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      const record = vi.mocked(host.draw).getMockImplementation()!;
      vi.mocked(host.draw).mockImplementationOnce(op => {
        record(op);
        core.invoke('viewport', [1, 2, 7, 8]);
        draw();
        core.getError();
      });
      draw();
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(draws.map(d => d.state.viewport)).toEqual([[0, 0, 16, 16], [1, 2, 7, 8], [0, 0, 16, 16]]);
    } finally { core.dispose(); }
  });

  it('bounds the reusable reply reader to each record before any host draw', () => {
    const { state: { core, draws } } = observeBatchDraws(() => setup(), {
      editSize: (size, kind, offset) => kind === 1 && offset === 0 ? size - 4 : size,
    });
    try {
      scene(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(() => core.getError()).toThrow(/truncated Rust drawing reply/i);
      expect(draws).toHaveLength(0);
    } finally { core.dispose(); }
  });

  it('rejects a raster reference before the first draw of a fresh batch', ({ skip }) => {
    if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact')) skip();
    let corrupt = false;
    const { state: { core, draws } } = observeBatchDraws(() => setup(), {
      editTag: tag => corrupt ? tag | 0x100 : tag,
    });
    try {
      scene(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.getError();
      corrupt = true;
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(() => core.getError()).toThrow(/raster|reference/i);
      expect(draws).toHaveLength(1);
    } finally { core.dispose(); }
  });

  for (const { supported, geometry, raster } of [
    { supported: undefined, geometry: true, raster: true },
    { supported: 1, geometry: false, raster: true },
    { supported: 0x82, geometry: true, raster: false },
  ]) {
    it(`negotiates geometry independently of raster (requested=${supported ?? 'default'})`, ({ skip }) => {
      if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact')) skip();
      const { state: { core, draws }, batches } = observeBatchDraws(() => setup(), { supported });
      try {
        const { location } = scene(core);
        core.invoke('uniform4f', [location, 1, 0, 0, 1]);
        core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
        core.invoke('uniform4f', [location, 0, 1, 0, 1]);
        core.invoke('drawArrays', [GL.TRIANGLES, 1, 2]);
        expect(core.getError()).toBe(GL.NO_ERROR);
        core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
        expect(core.getError()).toBe(GL.NO_ERROR);
        const reused = geometry && expectGeometryReferences;
        const flags = (reused ? 0x200 : 0) | (raster ? 0x100 : 0);
        expect(batches.map(batch => batch.supported)).toEqual([supported ?? 15, supported ?? 15]);
        expect(batches.map(batch => batch.tags)).toEqual([[8, 8 | flags], [8]]);
        expect(draws.map(draw => [draw.first, draw.count])).toEqual([[0, 3], [1, 2], [0, 3]]);
        expect([...new Float32Array(draws[0].fragmentUniforms.slice().buffer)]).toEqual([1, 0, 0, 1]);
        expect([...new Float32Array(draws[1].fragmentUniforms.slice().buffer)]).toEqual([0, 1, 0, 1]);
        expect(draws[0].attributes).toEqual(draws[1].attributes);
        expect(draws[2].attributes).not.toBe(draws[1].attributes);
        expect(draws[0].attributes === draws[1].attributes).toBe(reused);
      } finally { core.dispose(); }
    });
  }

  it('decodes complete individual draw replies with batching disabled', () => {
    const { state: { core, draws }, batches } = observeBatchDraws(() => setup(), { direct: true });
    try {
      scene(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(batches).toEqual([]);
      expect(draws).toHaveLength(2);
      expect(draws[0].attributes).toEqual(draws[1].attributes);
      expect(draws[0].attributes).not.toBe(draws[1].attributes);
    } finally { core.dispose(); }
  });

  it('retains indexed geometry only when the exact descriptors match', ({ skip }) => {
    if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact')) skip();
    const { state: { core, draws }, batches } = observeBatchDraws(() => setup());
    try {
      const { buffer } = scene(core);
      core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(64), GL.STATIC_DRAW);
      const indexBuffer = core.createBuffer()!;
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, indexBuffer);
      core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array(16), GL.STATIC_DRAW);
      function vao(type = GL.FLOAT as number, normalized = false, stride = 0, offset = 0, enabled = true,
        element = indexBuffer) {
        const array = core.invoke('createVertexArrayOES', []) as VertexArrayHandle;
        core.invoke('bindVertexArrayOES', [array]);
        core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, element);
        core.invoke('vertexAttribPointer', [0, 2, type, normalized, stride, offset]);
        if (enabled) core.invoke('enableVertexAttribArray', [0]);
        return array;
      }
      const alternateIndexBuffer = core.createBuffer()!;
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, alternateIndexBuffer);
      core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array(16), GL.STATIC_DRAW);
      const plain = vao();
      const equivalent = vao();
      const byte = vao(GL.UNSIGNED_BYTE);
      const normalized = vao(GL.UNSIGNED_BYTE, true);
      const strided = vao(GL.UNSIGNED_BYTE, true, 8);
      const offset = vao(GL.UNSIGNED_BYTE, true, 8, 4);
      const constant = vao(GL.UNSIGNED_BYTE, true, 8, 4, false);
      const alternateIndex = vao(GL.FLOAT, false, 0, 0, true, alternateIndexBuffer);
      const ack = vi.fn();
      const bind = (array: VertexArrayHandle) => expect(core.enqueueVertexArrayBind!(array, ack)).toBe(true);
      const draw = (type: number = GL.UNSIGNED_BYTE, offset = 0) =>
        core.invoke('drawElements', [GL.TRIANGLES, 3, type, offset]);
      for (const array of [plain, equivalent, byte, normalized, strided, offset, constant, alternateIndex, plain]) {
        bind(array);
        draw();
      }
      draw(GL.UNSIGNED_BYTE, 2);
      draw(GL.UNSIGNED_SHORT, 2);
      draw(GL.UNSIGNED_SHORT, 2);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(ack.mock.calls).toEqual(Array.from({ length: 9 }, () => [true]));
      expect(batches[0].tags.map(tag => Boolean(tag & 0x200))).toEqual([
        false, expectGeometryReferences, false, false, false, false, false, false, false, false, false, expectGeometryReferences,
      ]);
      expect(draws.slice(0, 7).map(({ attributes: [attribute] }) =>
        [attribute.type, attribute.normalized, attribute.stride, attribute.offset, attribute.data !== null])).toEqual([
        [GL.FLOAT, false, 0, 0, true], [GL.FLOAT, false, 0, 0, true],
        [GL.UNSIGNED_BYTE, false, 0, 0, true], [GL.UNSIGNED_BYTE, true, 0, 0, true],
        [GL.UNSIGNED_BYTE, true, 8, 0, true], [GL.UNSIGNED_BYTE, true, 8, 4, true],
        [GL.UNSIGNED_BYTE, true, 8, 4, false],
      ]);
      expect(draws.slice(8).map(({ indices }) => [indices!.type, indices!.offset])).toEqual([
        [GL.UNSIGNED_BYTE, 0], [GL.UNSIGNED_BYTE, 2], [GL.UNSIGNED_SHORT, 2], [GL.UNSIGNED_SHORT, 2],
      ]);
      expect(draws[7].indices!.bufferVersion).not.toBe(draws[8].indices!.bufferVersion);

      core.bindBuffer(GL.ARRAY_BUFFER, buffer);
      core.bufferSubData(GL.ARRAY_BUFFER, 0, new Uint8Array([42]));
      draw(); draw();
      core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(64).fill(17), GL.DYNAMIC_DRAW);
      draw(); draw();
      core.bufferSubData(GL.ELEMENT_ARRAY_BUFFER, 0, new Uint8Array([1]));
      draw(); draw();
      bind(constant);
      draw();
      core.invoke('vertexAttrib4f', [0, -0, 1, 2, 3]);
      draw(); draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(batches.slice(1).map(batch => batch.tags.map(tag => Boolean(tag & 0x200)))).toEqual([
        [false, expectGeometryReferences], [false, expectGeometryReferences], [false, expectGeometryReferences, false],
        [false, expectGeometryReferences],
      ]);
      expect(draws[0].attributes[0].data![0]).toBe(0);
      expect(draws[12].attributes[0].data![0]).toBe(42);
      expect(draws[14].attributes[0].data![0]).toBe(17);
      expect(draws[0].indices!.data[0]).toBe(0);
      expect(draws[16].indices!.data[0]).toBe(1);
      expect(draws[19].attributes[0].constant).toEqual([-0, 1, 2, 3]);
    } finally { core.dispose(); }
  });

  it('keeps oversized buffer hits and VAO acknowledgments across reentrant drains', ({ skip }) => {
    if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact')) skip();
    const byteLength = 32 * 1024 * 1024 + 4;
    const { state: { core, host, draws }, batches } = observeBatchDraws(() => setup(1, byteLength));
    try {
      scene(core);
      const small = core.invoke('createVertexArrayOES', []) as VertexArrayHandle;
      const large = core.invoke('createVertexArrayOES', []) as VertexArrayHandle;
      core.invoke('bindVertexArrayOES', [large]);
      core.bufferData(GL.ARRAY_BUFFER, byteLength, GL.STATIC_DRAW);
      core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
      core.invoke('enableVertexAttribArray', [0]);
      const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      const innerAck = vi.fn();
      const outerAck = vi.fn();
      const record = vi.mocked(host.draw).getMockImplementation()!;
      vi.mocked(host.draw).mockImplementationOnce(op => {
        record(op);
        expect(core.enqueueVertexArrayBind!(small, innerAck)).toBe(true);
        draw(); draw();
        expect(core.getError()).toBe(GL.NO_ERROR);
      });
      draw();
      expect(core.enqueueVertexArrayBind!(large, outerAck)).toBe(true);
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(innerAck.mock.calls).toEqual([[true]]);
      expect(outerAck.mock.calls).toEqual([[true]]);
      expect(core.enqueueVertexArrayBind!(large, outerAck)).toBe(true);
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(batches.map(batch => batch.tags.map(tag => Boolean(tag & 0x200)))).toEqual([
        [false, expectGeometryReferences], [false, expectGeometryReferences], [false],
      ]);
      const [initial, innerFirst, innerSecond, resumed, next] = draws.map(draw => draw.attributes[0].data);
      expect(initial?.byteLength).toBe(byteLength);
      expect(innerFirst).toBeNull();
      expect(innerSecond).toBeNull();
      expect(resumed === initial).toBe(expectGeometryReferences);
      expect(next).toBe(resumed);
      expect(core.invoke('commandBatchStatsForTesting', [])).toMatchObject({
        bufferCopies: expectGeometryReferences ? 1 : 2,
      });
    } finally { core.dispose(); }
  });

  it('rejects geometry references without a predecessor in the drain', ({ skip }) => {
    if (!WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact')) skip();
    let corrupt = false;
    const { state: { core, draws } } = observeBatchDraws(() => setup(), {
      editTag: tag => corrupt ? tag | 0x200 : tag,
    });
    try {
      scene(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.getError();
      corrupt = true;
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(() => core.getError()).toThrow(/geometry reference/i);
      expect(draws).toHaveLength(1);
    } finally { core.dispose(); }
  });

  it('preserves winding and GL errors across queued draws on each supported transport', () => {
    const { core, draws } = setup();
    const batchedWinding = WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_numeric_opcode_max');
    try {
      scene(core);
      core.getError();
      const stats = () => core.invoke('commandBatchStatsForTesting', []) as { commands: number; batches: number } | null;
      const before = stats();
      core.invoke('frontFace', [GL.CW]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.invoke('frontFace', [0xffff]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.invoke('frontFace', [GL.CCW]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      if (before && batchedWinding) expect(stats()).toMatchObject({ commands: before.commands + 6, batches: before.batches });
      expect(core.invoke('getParameter', [GL.FRONT_FACE])).toBe(GL.CCW);
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(draws.map(draw => draw.state.frontFace)).toEqual([GL.CW, GL.CW, GL.CCW]);
      if (before) expect(stats()!.batches - before.batches).toBe(batchedWinding ? 1 : 3);
    } finally { core.dispose(); }
  });

  it('gates sRGB encodings and preserves upload and attachment state', () => {
    const { core, resources } = setup();
    try { checkSrgbTextureState(core, resources); } finally { core.dispose(); }
  });

  it('retains full-precision float texture updates through the resource transport', () => {
    const { core, resources } = setup();
    try { checkFloatTextureStorage(core, resources); } finally { core.dispose(); }
  });

  it('retains buffer storage for an unbound vertex array and rejects stale names', () => {
    checkVertexArrayOwnership(setup().core);
  });

  it('validates every matrix column and snapshots its generic attribute state', () => {
    const { core, draws, setLayout } = setup();
    try {
      setLayout({ attributes: [{ name: 'matrix', type: GL.FLOAT_MAT3, size: 1, location: 1 }] });
      scene(core);
      checkMatrixColumnDraws(core, () => draws);
    } finally { core.dispose(); }
  });
  it('plans line and fan draws with WebGL1 culling and index validation', () => {
    const { core, draws } = setup();
    try {
      scene(core);
      checkPrimitiveDraws(core, () => { core.drainPendingCommands?.(); return draws; });
    } finally {
      core.dispose();
    }
  });
  it('preserves the complete shared Buffer contract in the rendering context', async () => {
    const result = await runBufferCoreContract(
      (options) => setup(options.contextId, options.maxBufferBytes).core,
    );
    expect(result.evidence.checks.filter((check) => !check.passed)).toEqual([]);
  });
  it('reuses interleaved Buffer versions across submissions and replaces changed storage', () => {
    const { core, draws } = setup();
    try {
      const { buffer: first } = scene(core);
      const second = core.createBuffer()!;
      const source = new Uint8Array(24).fill(5);
      core.bindBuffer(GL.ARRAY_BUFFER, second);
      core.bufferData(GL.ARRAY_BUFFER, source, GL.STATIC_DRAW);
      source.fill(99);

      function draw(buffer: BufferHandle): Uint8Array {
        core.bindBuffer(GL.ARRAY_BUFFER, buffer);
        core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
        core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
        core.drainPendingCommands?.();
        return draws.at(-1)!.attributes[0].data!;
      }

      const firstVersion = draw(first);
      const secondVersion = draw(second);
      core.invoke('flush', []);
      expect(draw(first)).toBe(firstVersion);
      expect(draw(second)).toBe(secondVersion);
      expect(secondVersion[0]).toBe(5);

      core.bufferSubData(GL.ARRAY_BUFFER, 0, new Uint8Array([7]));
      expect(draw(second)[0]).toBe(7);
      core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24).fill(8), GL.STATIC_DRAW);
      expect(draw(second)[0]).toBe(8);
      expect(secondVersion[0]).toBe(5);
      core.deleteBuffer(second);
      const replacement = core.createBuffer()!;
      core.bindBuffer(GL.ARRAY_BUFFER, replacement);
      core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24).fill(9), GL.STATIC_DRAW);
      expect(draw(replacement)[0]).toBe(9);
      expect(draw(first)).toBe(firstVersion);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('evicts old Buffer snapshots when the snapshot count reaches its limit', () => {
    const { core, draws } = setup();
    try {
      const { buffer: first } = scene(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const original = draws[0].attributes[0].data;
      for (let i = 0; i < 512; i++) {
        core.bindBuffer(GL.ARRAY_BUFFER, core.createBuffer()!);
        core.bufferData(GL.ARRAY_BUFFER, 24, GL.STATIC_DRAW);
        core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
        core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      }
      core.bindBuffer(GL.ARRAY_BUFFER, first);
      core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const latest = draws.at(-1)!.attributes[0].data;
      expect(draws).toHaveLength(514);
      expect(latest).toEqual(original);
      expect(latest).not.toBe(original);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('roundtrips UTF16 source and names, including lone surrogate code units', () => {
    const { core, compile } = setup();
    try {
      const shader = core.invoke('createShader', [GL.VERTEX_SHADER]);
      const source = '\ud800\0// 中文\udfff';
      core.invoke('shaderSource', [shader, source]);
      expect(core.invoke('getShaderSource', [shader])).toBe(source);
      core.invoke('compileShader', [shader]);
      expect(compile).toHaveBeenCalledWith(source, 'vertex', 0);
      const program = core.invoke('createProgram', []);
      core.invoke('bindAttribLocation', [program, 0, '\ud800']);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      core.invoke('getShaderSource', [program]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
    } finally {
      core.dispose();
    }
  });
  it('keeps owned Buffer and uniform snapshots through updates and failed/successful relinking', () => {
    const state = setup();
    const { core } = state;
    try {
      const { program, fragment, location } = scene(core);
      core.invoke('uniform4fv', [location, new Float32Array([1, 0, 0, 1])]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.bufferSubData(GL.ARRAY_BUFFER, 0, new Uint8Array([9, 8]));
      core.invoke('uniform4f', [location, 0, 1, 0, 1]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws).toHaveLength(2);
      expect(Array.from(state.draws[0].attributes[0].data!.slice(0, 2))).toEqual([0, 0]);
      expect(Array.from(state.draws[1].attributes[0].data!.slice(0, 2))).toEqual([9, 8]);
      expect(
        new DataView(
          state.draws[0].fragmentUniforms.buffer,
          state.draws[0].fragmentUniforms.byteOffset,
        ).getFloat32(0, true),
      ).toBe(1);
      core.invoke('shaderSource', [fragment, 'modified']);
      core.invoke('compileShader', [fragment]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws).toHaveLength(3);
      expect(state.draws[2].attributes[0].data).toBe(state.draws[1].attributes[0].data);
      expect(state.draws[1].attributes[0].data).not.toBe(state.draws[0].attributes[0].data);
      state.failLink();
      core.invoke('linkProgram', [program]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      core.invoke('uniform4f', [location, 1, 1, 1, 1]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      state.succeedLink();
      core.invoke('linkProgram', [program]);
      const fresh = core.invoke('getUniformLocation', [program, 'u_color']);
      expect(Array.from(core.invoke('getUniform', [program, fresh]) as Float32Array)).toEqual([0, 0, 0, 0]);
      core.invoke('uniform4f', [location, 1, 1, 1, 1]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
    } finally {
      core.dispose();
    }
  });
  it('transports unrestricted float values and supports every null uniform entrypoint', () => {
    const { core } = setup();
    try {
      const { program, location } = scene(core);
      core.invoke('uniform4f', [location, NaN, Infinity, -Infinity, 1]);
      const values = core.invoke('getUniform', [program, location]) as Float32Array;
      expect(Number.isNaN(values[0])).toBe(true);
      expect(Array.from(values.slice(1))).toEqual([Infinity, -Infinity, 1]);
      for (const op of [
        'uniform1f',
        'uniform2f',
        'uniform3f',
        'uniform4f',
        'uniform1fv',
        'uniform2fv',
        'uniform3fv',
        'uniform4fv',
        'uniform1i',
        'uniform2i',
        'uniform3i',
        'uniform4i',
        'uniform1iv',
        'uniform2iv',
        'uniform3iv',
        'uniform4iv',
        'uniformMatrix2fv',
        'uniformMatrix3fv',
        'uniformMatrix4fv',
      ]) {
        expect(core.invoke(op, [null, new Float32Array([1])])).toBeUndefined();
        expect(core.getError()).toBe(GL.NO_ERROR);
      }
      core.invoke('uniform4fv', [location, [1, 2, 3]]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
    } finally {
      core.dispose();
    }
  });
  it('decodes clear/indexed draws and validates precision and attribute limits', async () => {
    const { core, host, draws } = setup();
    try {
      scene(core);
      core.invoke('viewport', [1, 2, 3, 4]);
      core.invoke('clearColor', [0.1, 0.2, 0.3, 1]);
      core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
      core.drainPendingCommands?.();
      expect(host.clear).toHaveBeenCalledTimes(1);
      expect(Array.from(core.invoke('getParameter', [GL.VIEWPORT]) as Int32Array)).toEqual([1, 2, 3, 4]);
      const indices = core.createBuffer()!;
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, indices);
      core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2]), GL.STATIC_DRAW);
      core.invoke('drawElements', [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, 0]);
      core.drainPendingCommands?.();
      expect(draws).toHaveLength(1);
      expect(Array.from(draws[0].indices!.data)).toEqual([0, 1, 2]);
      expect(core.invoke('getShaderPrecisionFormat', [GL.VERTEX_SHADER, GL.HIGH_FLOAT])).toEqual({
        rangeMin: 127,
        rangeMax: 127,
        precision: 23,
      });
      core.invoke('getShaderPrecisionFormat', [0, GL.HIGH_FLOAT]);
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      core.invoke('enableVertexAttribArray', [8]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      core.invoke('vertexAttrib4f', [0, 1, 2, 3, 4]);
      core.invoke('vertexAttrib4fv', [0, [9, 8, 7]]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(
        Array.from(core.invoke('getVertexAttrib', [0, GL.CURRENT_VERTEX_ATTRIB]) as Float32Array),
      ).toEqual([1, 2, 3, 4]);
      core.bindBuffer(GL.ARRAY_BUFFER, null);
      core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(core.invoke('getVertexAttrib', [0, GL.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING])).toBeNull();
      await Promise.resolve();
      expect(host.flush).toHaveBeenCalledTimes(1);
    } finally {
      core.dispose();
    }
  });
});

describe('typed uniform and raster draw snapshots', () => {
  it('tracks polygon offset, single-sample coverage and raster precision', () => {
    const { core } = setup();
    try {
      checkOffsetAndSampleState(core);
    } finally {
      core.dispose();
    }
  });
  it('preserves hint and requested line width through invalid mutations', () => {
    const { core } = setup();
    try {
      checkHintAndLineWidth(core);
    } finally {
      core.dispose();
    }
  });
  it('preserves i32, boolean, matrix/array packing and non-current program queries', () => {
    const state = setup();
    const { core } = state;
    const uniform = (
      name: string,
      type: number,
      size: number,
      offset: number,
      arrayStride = 0,
      matrixStride = 0,
    ) => ({ name, type, size, vertexOffset: offset, fragmentOffset: offset, arrayStride, matrixStride });
    state.setLayout({
      uniforms: [
        uniform('u_int', GL.INT_VEC4, 1, 0),
        uniform('u_bool', GL.BOOL_VEC3, 1, 16),
        uniform('u_matrix', GL.FLOAT_MAT3, 2, 32, 48, 16),
        uniform('u_array', GL.FLOAT_VEC2, 3, 128, 16),
        uniform('u_single', GL.FLOAT, 1, 180, 16),
      ],
      vertexUniformBufferSize: 192,
      fragmentUniformBufferSize: 192,
    });
    try {
      const { program } = scene(core);
      const location = (name: string) => core.invoke('getUniformLocation', [program, name]);
      const integers = new Int32Array([2147483647, -2147483648, 16777217, -16777217]);
      core.invoke('uniform4iv', [location('u_int'), integers]);
      const result = core.invoke('getUniform', [program, location('u_int')]);
      expect(result).toBeInstanceOf(Int32Array);
      expect(Array.from(result as Int32Array)).toEqual(Array.from(integers));
      core.invoke('uniform3fv', [location('u_bool'), new Float32Array([0, NaN, -1])]);
      expect(core.invoke('getUniform', [program, location('u_bool')])).toEqual([false, true, true]);
      core.invoke('uniformMatrix3fv', [
        location('u_matrix'),
        false,
        new Float32Array(Array.from({ length: 18 }, (_, index) => index + 1)),
      ]);
      expect(
        Array.from(core.invoke('getUniform', [program, location('u_matrix[1]')]) as Float32Array),
      ).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18]);
      core.invoke('uniform2fv', [location('u_array'), [1, 2, 3, 4, 5, 6, 7, 8]]);
      core.invoke('uniform1fv', [location('u_single'), [9, 10, 11]]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(core.invoke('getUniform', [program, location('u_single')])).toBe(9);
      expect(core.invoke('getActiveUniform', [program, 4])).toEqual({
        name: 'u_single[0]',
        type: GL.FLOAT,
        size: 1,
      });
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const bytes = state.draws[0].vertexUniforms;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      expect(view.getInt32(8, true)).toBe(16777217);
      expect(view.getFloat32(48, true)).toBe(4);
      expect(view.getFloat32(80, true)).toBe(10);
      expect(view.getFloat32(160, true)).toBe(5);
      expect(Array.from(bytes.slice(44, 48))).toEqual([0, 0, 0, 0]);
      core.invoke('uniformMatrix3fv', [location('u_matrix'), true, new Float32Array(9)]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      core.invoke('uniform3fv', [location('u_bool'), new Float32Array(2)]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      core.invoke('uniformMatrix3fv', [null, true, new Float32Array(0)]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      core.invoke('uniformMatrix3fv', [{ ...(location('u_matrix') as LogicalHandle), generation: 0 }, true,
        new Float32Array(0)]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      core.invoke('useProgram', [null]);
      expect(Array.from(core.invoke('getUniform', [program, location('u_int')]) as Int32Array)).toEqual(
        Array.from(integers),
      );
    } finally {
      core.dispose();
    }
  });
  it('supports scalar bool/sampler queries and rejects invalid sampler units atomically', () => {
    const state = setup();
    const { core } = state;
    state.setLayout({
      uniforms: [
        {
          name: 'u_bool',
          type: GL.BOOL,
          size: 1,
          vertexOffset: 0,
          fragmentOffset: 0,
          arrayStride: 0,
          matrixStride: 0,
        },
      ],
      samplers: [{ name: 'u_texture', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }],
      vertexUniformBufferSize: 16,
      fragmentUniformBufferSize: 16,
    });
    try {
      const { program } = scene(core);
      const boolean = core.invoke('getUniformLocation', [program, 'u_bool']);
      const sampler = core.invoke('getUniformLocation', [program, 'u_texture']);
      core.invoke('uniform1f', [boolean, NaN]);
      expect(core.invoke('getUniform', [program, boolean])).toBe(true);
      core.invoke('uniform1iv', [sampler, new Int32Array([7])]);
      expect(core.invoke('getUniform', [program, sampler])).toBe(7);
      core.invoke('uniform1i', [sampler, 8]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(core.invoke('getUniform', [program, sampler])).toBe(7);
    } finally {
      core.dispose();
    }
  });
  it('roundtrips complete raster snapshots and retains state after invalid changes', () => {
    const state = setup();
    const { core } = state;
    try {
      scene(core);
      for (const capability of [GL.BLEND, GL.CULL_FACE, GL.DEPTH_TEST, GL.SCISSOR_TEST])
        core.invoke('enable', [capability]);
      core.invoke('scissor', [-1, 2, 8, 9]);
      core.invoke('colorMask', [true, false, true, false]);
      core.invoke('depthMask', [false]);
      core.invoke('depthFunc', [GL.LEQUAL]);
      core.invoke('depthRange', [-1, 2]);
      core.invoke('blendColor', [0.2, 0.3, 0.4, 0.5]);
      core.invoke('blendFuncSeparate', [GL.SRC_ALPHA, GL.ONE_MINUS_SRC_ALPHA, GL.ONE, GL.ZERO]);
      core.invoke('blendEquationSeparate', [GL.FUNC_ADD, GL.FUNC_REVERSE_SUBTRACT]);
      core.invoke('frontFace', [GL.CW]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const raster = state.draws[0].state;
      expect(raster).toMatchObject({
        scissor: [-1, 2, 8, 9],
        colorMask: [true, false, true, false],
        depthTest: true,
        depthMask: false,
        depthFunc: GL.LEQUAL,
        depthRange: [0, 1],
        blend: true,
        cull: true,
        frontFace: GL.CW,
        scissorTest: true,
        blendEquationAlpha: GL.FUNC_REVERSE_SUBTRACT,
      });
      expect(core.invoke('getParameter', [GL.COLOR_WRITEMASK])).toEqual([true, false, true, false]);
      core.invoke('viewport', [-2, 3, 99999, 99999]);
      expect(Array.from(core.invoke('getParameter', [GL.VIEWPORT]) as Int32Array)).toEqual([
        -2, 3, 4096, 4096,
      ]);
      core.invoke('viewport', [0, 0, 16, 16]);
      expect(Array.from(core.invoke('getParameter', [GL.SCISSOR_BOX]) as Int32Array)).toEqual([-1, 2, 8, 9]);
      core.invoke('depthRange', [1, 0]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      core.invoke('blendFuncSeparate', [GL.ONE, GL.ZERO, GL.ONE, GL.SRC_ALPHA_SATURATE]);
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      core.invoke('clear', [GL.COLOR_BUFFER_BIT | GL.DEPTH_BUFFER_BIT]);
      core.drainPendingCommands?.();
      expect(state.host.clear).toHaveBeenCalledWith(
        expect.anything(),
        raster,
        expect.anything(),
        expect.anything(),
        expect.anything(),
      );
    } finally {
      core.dispose();
    }
  });
});

describe('owned texture resource protocol', () => {
  const upload = (bytes: Uint8Array, viewType = 'Uint8Array') => ({ bytes, viewType });
  function define(
    core: DrawingCore,
    width: number,
    height: number,
    format: number,
    data: ReturnType<typeof upload> | null,
  ) {
    core.invoke('texImage2D', [GL.TEXTURE_2D, 0, format, width, height, 0, format, GL.UNSIGNED_BYTE, data]);
  }
  function texture(core: DrawingCore) {
    const value = core.invoke('createTexture', []);
    expect(core.invoke('isTexture', [value])).toBe(false);
    core.invoke('bindTexture', [GL.TEXTURE_2D, value]);
    expect(core.invoke('isTexture', [value])).toBe(true);
    return value;
  }
  function sampled(state: ReturnType<typeof setup>) {
    state.setLayout({
      samplers: [{ name: 'u_texture', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }],
    });
    return scene(state.core);
  }
  for (const supported of [3, 7]) {
    it(`isolates sampled bindings across unit switches and nested drains (mask ${supported})`, () => {
      const { state, batches } = observeBatchDraws(() => setup(), { supported });
      const { core, host, draws } = state;
      try {
        const { program, location: color } = sampled(state);
        const location = core.invoke('getUniformLocation', [program, 'u_texture']);
        for (const unit of [0, 1]) {
          core.invoke('activeTexture', [GL.TEXTURE0 + unit]);
          texture(core);
          define(core, 1, 1, GL.RGBA, upload(new Uint8Array([unit, 0, 0, 255])));
        }
        const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
        const record = vi.mocked(host.draw).getMockImplementation()!;
        vi.mocked(host.draw).mockImplementationOnce(operation => {
          record(operation);
          core.invoke('uniform1i', [location, 1]);
          core.invoke('uniform4f', [color, 3, 0, 0, 1]);
          draw();
          core.invoke('uniform4f', [color, 4, 0, 0, 1]);
          draw();
          core.drainPendingCommands!();
        });
        core.invoke('uniform4f', [color, 1, 0, 0, 1]);
        draw();
        core.invoke('uniform4f', [color, 2, 0, 0, 1]);
        draw();
        core.drainPendingCommands!();
        const values = () => draws.slice(0, 4).map(draw =>
          new DataView(draw.fragmentUniforms.buffer, draw.fragmentUniforms.byteOffset, 4).getFloat32(0, true));
        expect(values()).toEqual([1, 3, 4, 2]);
        core.invoke('uniform1i', [location, 0]);
        draw();
        core.invoke('uniform1i', [location, 1]);
        draw();
        draw();
        core.drainPendingCommands!();
        expect(values()).toEqual([1, 3, 4, 2]);
        expect(draws.map(draw => draw.textures[0].storage!.data![0])).toEqual([0, 1, 1, 0, 0, 1, 1]);
        const hit = supported === 7 && process.env.REFRAL_WASM_TEST_LEGACY_TEXTURES !== '1'
          && WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact');
        expect(batches.map(batch => batch.tags.map(tag => Boolean(tag & 0x400))))
          .toEqual([[false, hit], [false, hit], [false, false, hit]]);
        expect(core.getError()).toBe(GL.NO_ERROR);
      } finally { core.dispose(); }
    });
  }

  it('keeps the texture wire reference on an identical validated sampler write', () => {
    const { state, batches } = observeBatchDraws(() => setup());
    const { core, draws } = state;
    try {
      const { program } = sampled(state);
      const location = core.invoke('getUniformLocation', [program, 'u_texture']);
      texture(core);
      define(core, 1, 1, GL.RGBA, upload(new Uint8Array([7, 0, 0, 255])));
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.invoke('uniform1iv', [location, new Int32Array([0])]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      const hit = process.env.REFRAL_WASM_TEST_LEGACY_TEXTURES !== '1'
        && WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact');
      expect(batches[0].tags.map(tag => Boolean(tag & 0x400))).toEqual([false, hit]);
      expect(draws[0].textures[0].storage).toBe(draws[1].textures[0].storage);
    } finally { core.dispose(); }
  });

  it('preserves sampler changes for two incomplete textures in the same drain', () => {
    const { state, batches } = observeBatchDraws(() => setup());
    const { core, draws } = state;
    try {
      const { program } = sampled(state);
      const location = core.invoke('getUniformLocation', [program, 'u_texture']);
      for (const unit of [0, 1]) {
        core.invoke('activeTexture', [GL.TEXTURE0 + unit]);
        texture(core);
        core.invoke('texParameteri', [GL.TEXTURE_2D, GL.TEXTURE_MAG_FILTER, unit ? GL.LINEAR : GL.NEAREST]);
      }
      for (const unit of [0, 1, 0]) {
        core.invoke('uniform1i', [location, unit]);
        core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      }
      core.drainPendingCommands!();
      expect(batches.at(-1)!.tags.map(tag => tag & 0x400)).toEqual([0, 0, 0]);
      expect(draws.map(draw => draw.textures[0].parameters.magFilter)).toEqual([GL.NEAREST, GL.LINEAR, GL.NEAREST]);
      expect(draws.every(draw => draw.textures[0].storage === null)).toBe(true);
    } finally { core.dispose(); }
  });

  it('copies five formats, null definitions, view offsets, alignment, flip and premultiply', () => {
    const state = setup();
    const { core } = state;
    try {
      texture(core);
      for (const [format, input, expected] of [
        [GL.RGBA, [10, 20, 30, 40], [10, 20, 30, 40]],
        [GL.RGB, [10, 20, 30], [10, 20, 30, 255]],
        [GL.ALPHA, [40], [0, 0, 0, 40]],
        [GL.LUMINANCE, [10], [10, 10, 10, 255]],
        [GL.LUMINANCE_ALPHA, [10, 40], [10, 10, 10, 40]],
      ] as const) {
        const bytes = new Uint8Array([99, ...input, 88]);
        define(core, 1, 1, format, upload(bytes.subarray(1, 1 + input.length)));
        bytes.fill(0);
        const operation = state.operations.at(-1)!;
        expect(operation.kind).toBe('define-texture');
        if (operation.kind === 'define-texture') expect(Array.from(operation.data)).toEqual(expected);
        define(core, 1, 1, format, null);
        const zero = state.operations.at(-1)!;
        if (zero.kind === 'define-texture')
          expect(Array.from(zero.data)).toEqual([
            0,
            0,
            0,
            format === GL.RGB || format === GL.LUMINANCE ? 255 : 0,
          ]);
      }
      core.invoke('pixelStorei', [GL.UNPACK_FLIP_Y_WEBGL, 1]);
      core.invoke('pixelStorei', [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1]);
      define(
        core,
        1,
        2,
        GL.RGBA,
        upload(new Uint8Array([100, 50, 0, 255, 200, 100, 50, 128]), 'Uint8ClampedArray'),
      );
      const flipped = state.operations.at(-1)!;
      if (flipped.kind === 'define-texture')
        expect(Array.from(flipped.data)).toEqual([100, 50, 25, 128, 100, 50, 0, 255]);
      core.invoke('pixelStorei', [GL.UNPACK_FLIP_Y_WEBGL, 0]);
      core.invoke('pixelStorei', [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0]);
      define(core, 2, 2, GL.RGB, upload(new Uint8Array([1, 2, 3, 4, 5, 6, 99, 99, 7, 8, 9, 10, 11, 12])));
      const aligned = state.operations.at(-1)!;
      if (aligned.kind === 'define-texture')
        expect(Array.from(aligned.data)).toEqual([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255]);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('samples stable versions across units, updates, reallocations and deletion', () => {
    const state = setup();
    const { core } = state;
    try {
      const { program } = sampled(state);
      const first = texture(core);
      define(core, 1, 1, GL.RGBA, upload(new Uint8Array([255, 0, 0, 255])));
      core.invoke('activeTexture', [GL.TEXTURE0 + 1]);
      const second = texture(core);
      define(core, 1, 1, GL.RGBA, upload(new Uint8Array([0, 0, 255, 255])));
      const sampler = core.invoke('getUniformLocation', [program, 'u_texture']);
      core.invoke('uniform1i', [sampler, 1]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const original = state.draws[0].textures[0].storage!;
      expect(Array.from(original.data!)).toEqual([0, 0, 255, 255]);
      const source = new Uint8Array([0, 255, 0, 255]);
      core.invoke('texSubImage2D', [GL.TEXTURE_2D, 0, 0, 0, 1, 1, GL.RGBA, GL.UNSIGNED_BYTE, upload(source)]);
      source.fill(0);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const updated = state.draws[1].textures[0].storage!;
      expect(Array.from(updated.update!.data)).toEqual([0, 255, 0, 255]);
      expect(updated.parent).toBe(original);
      expect(Array.from(original.data!)).toEqual([0, 0, 255, 255]);
      define(core, 1, 1, GL.RGBA, upload(new Uint8Array([1, 2, 3, 255])));
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const reallocated = state.draws[2].textures[0].storage!;
      expect(reallocated.reference!.storageGeneration).toBe(2);
      core.invoke('deleteTexture', [second]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws[3].textures[0].storage).toBeNull();
      expect(Array.from(reallocated.data!)).toEqual([1, 2, 3, 255]);
      core.invoke('activeTexture', [GL.TEXTURE0]);
      expect(core.invoke('getParameter', [GL.TEXTURE_BINDING_2D])).toEqual(first);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('validates upload types/null and NPOT completeness without resource version changes on failures', () => {
    const state = setup();
    const { core } = state;
    try {
      sampled(state);
      texture(core);
      define(core, 3, 2, GL.LUMINANCE, null);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws[0].textures[0].storage).toBeNull();
      for (const [parameter, value] of [
        [GL.TEXTURE_MIN_FILTER, GL.LINEAR],
        [GL.TEXTURE_WRAP_S, GL.CLAMP_TO_EDGE],
        [GL.TEXTURE_WRAP_T, GL.CLAMP_TO_EDGE],
      ])
        core.invoke('texParameteri', [GL.TEXTURE_2D, parameter, value]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const storage = state.draws[1].textures[0].storage!;
      expect(storage.width).toBe(3);
      expect(storage.height).toBe(2);
      const count = state.operations.length;
      core.invoke('texSubImage2D', [GL.TEXTURE_2D, 0, 0, 0, 1, 1, GL.LUMINANCE, GL.UNSIGNED_BYTE, null]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      define(core, 1, 1, GL.RGBA, upload(new Uint8Array(4), 'Float32Array'));
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(state.operations).toHaveLength(count);
      core.invoke('texSubImage2D', [
        GL.TEXTURE_2D,
        0,
        0,
        0,
        0,
        1,
        GL.LUMINANCE,
        GL.UNSIGNED_BYTE,
        upload(new Uint8Array()),
      ]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(state.operations).toHaveLength(count);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws[2].textures[0].storage).toBe(storage);
    } finally {
      core.dispose();
    }
  });
  it('copies large output arenas before later memory growth and command reuse', () => {
    const state = setup();
    const { core } = state;
    try {
      sampled(state);
      texture(core);
      core.invoke('texParameteri', [GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, GL.NEAREST]);
      const source = new Uint8Array(512 * 512 * 4).fill(0x55);
      define(core, 512, 512, GL.RGBA, upload(source));
      source.fill(0);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const original = state.draws[0].textures[0].storage!;
      expect(original.data).toHaveLength(512 * 512 * 4);
      expect(original.data![0]).toBe(0x55);
      expect(original.data!.at(-1)).toBe(0x55);
      define(core, 512, 512, GL.RGBA, upload(new Uint8Array(512 * 512 * 4).fill(0x77)));
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws[1].textures[0].storage!.data![0]).toBe(0x77);
      expect(original.data!.at(-1)).toBe(0x55);
    } finally {
      core.dispose();
    }
  });
});

describe('framebuffer targets and ordered GPU writes', () => {
  function offscreen(core: DrawingCore, width = 2, height = 2) {
    const texture = core.invoke('createTexture', []);
    core.invoke('bindTexture', [GL.TEXTURE_2D, texture]);
    core.invoke('texImage2D', [GL.TEXTURE_2D, 0, GL.RGBA, width, height, 0, GL.RGBA, GL.UNSIGNED_BYTE, null]);
    core.invoke('texParameteri', [GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, GL.NEAREST]);
    const depth = core.invoke('createRenderbuffer', []);
    core.invoke('bindRenderbuffer', [GL.RENDERBUFFER, depth]);
    core.invoke('renderbufferStorage', [GL.RENDERBUFFER, GL.DEPTH_COMPONENT16, width, height]);
    const framebuffer = core.invoke('createFramebuffer', []);
    core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, framebuffer]);
    core.invoke('framebufferTexture2D', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, texture, 0]);
    core.invoke('framebufferRenderbuffer', [GL.FRAMEBUFFER, GL.DEPTH_ATTACHMENT, GL.RENDERBUFFER, depth]);
    expect(core.invoke('checkFramebufferStatus', [GL.FRAMEBUFFER])).toBe(GL.FRAMEBUFFER_COMPLETE);
    return { texture, depth, framebuffer };
  }
  it('batches alternating materials and passes while keeping draw, clear and copy work', () => {
    const state = setup();
    const { core, draws, events } = state;
    try {
      const first = offscreen(core);
      const second = offscreen(core);
      state.setLayout({ samplers: [
        { name: 'u_texture', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 },
      ] });
      const { buffer, program, location } = scene(core);
      const alternate = core.createBuffer()!;
      core.bindBuffer(GL.ARRAY_BUFFER, alternate);
      core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24).fill(2), GL.STATIC_DRAW);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, null]);
      const copyTarget = core.invoke('createTexture', []);
      core.invoke('bindTexture', [GL.TEXTURE_2D, copyTarget]);
      core.invoke('texImage2D', [GL.TEXTURE_2D, 0, GL.RGBA, 2, 2, 0, GL.RGBA, GL.UNSIGNED_BYTE, null]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      const start = batchStats(core).batches;
      const firstEvent = events.length;
      for (let i = 0; i < 20; i++) {
        const odd = i % 2 !== 0;
        core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, odd ? first.framebuffer : second.framebuffer]);
        core.invoke('colorMask', [true, !odd, true, true]);
        core.invoke('clearColor', [0, 0, 0, 1]);
        core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
        core.invoke('useProgram', [program]);
        core.bindBuffer(GL.ARRAY_BUFFER, odd ? alternate : buffer);
        core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
        core.invoke('enableVertexAttribArray', [0]);
        core.invoke('activeTexture', [GL.TEXTURE0]);
        core.invoke('bindTexture', [GL.TEXTURE_2D, odd ? second.texture : first.texture]);
        core.invoke('uniform4f', [location, 1, 0, 0, 1]);
        core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      }
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, null]);
      core.invoke('bindTexture', [GL.TEXTURE_2D, copyTarget]);
      core.invoke('copyTexSubImage2D', [GL.TEXTURE_2D, 0, 0, 0, 0, 0, 1, 1]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(batchStats(core).batches - start).toBe(stateBatchAvailable() ? 1 : 40);
      expect(draws.map(draw => draw.attributes[0].data?.[0])).toEqual(Array.from({ length: 20 }, (_, i) => i % 2 * 2));
      expect(draws.map(draw => draw.state.colorMask[1])).toEqual(Array.from({ length: 20 }, (_, i) => i % 2 === 0));
      expect(events.slice(firstEvent)).toEqual([
        ...Array.from({ length: 20 }, () => ['clear', 'write-texture', 'draw', 'write-texture']).flat(),
        'copy-texture',
      ]);
    } finally { core.dispose(); }
  });

  it('rejects the sampled texture after a framebuffer switch and preserves draw/write order', () => {
    const { state, batches } = observeBatchDraws(() => setup());
    const { core, draws, events } = state;
    try {
      const first = offscreen(core);
      const second = offscreen(core);
      core.invoke('bindTexture', [GL.TEXTURE_2D, first.texture]);
      state.setLayout({ samplers: [
        { name: 'u_texture', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 },
      ] });
      scene(core);
      const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      const priorEvents = events.length;
      draw(); draw();
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, first.framebuffer]);
      draw(); draw();
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(draws).toHaveLength(2);
      expect(events.slice(priorEvents)).toEqual(['draw', 'write-texture', 'draw', 'write-texture']);
      const hit = process.env.REFRAL_WASM_TEST_LEGACY_TEXTURES !== '1'
        && WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_run_compact');
      expect(batches[0].tags.map(tag => Boolean(tag & 0x400))).toEqual([false, hit]);
      expect(draws[0].target.color).toBe(draws[1].target.color);
      expect(draws[0].target.color).not.toBe(draws[0].textures[0].storage);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, second.framebuffer]);
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(draws).toHaveLength(3);
      expect(batches[1].tags).toEqual([8]);
    } finally { core.dispose(); }
  });
  it('prepares reads against the current canonical FBO version without advancing it', () => {
    const state = setup();
    const { core } = state;
    try {
      offscreen(core, 5, 3);
      core.invoke('clearColor', [0.25, 0.5, 0.75, 1]);
      core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
      const target = core.captureTarget();
      const operationCount = state.operations.length;
      const read = core.prepareReadPixels({
        x: -1,
        y: 1,
        width: 8,
        height: 4,
        format: GL.RGBA,
        type: GL.UNSIGNED_BYTE,
        viewType: 'Uint8Array',
        byteLength: 128,
      })!;
      expect(read.target.color).toBe(target.color);
      expect(read.target.depth).toBe(target.depth);
      expect(read.target).toEqual(target);
      expect(read).toMatchObject({
        sourceX: 0,
        sourceY: 1,
        copyWidth: 5,
        copyHeight: 2,
        destinationOffset: 4,
        destinationStride: 32,
        requiredBytes: 128,
      });
      expect(state.operations).toHaveLength(operationCount);
      expect(core.captureTarget()).toEqual(target);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('encodes the target before advancing its canonical write alias and samples that allocation', () => {
    const state = setup(1, 1024 * 1024, 4096, { alpha: false, depth: false });
    const { core } = state;
    try {
      const { program } = scene(core);
      expect(core.invoke('getParameter', [GL.ALPHA_BITS])).toBe(0);
      expect(core.invoke('getParameter', [GL.DEPTH_BITS])).toBe(0);
      const target = offscreen(core);
      expect(core.invoke('getParameter', [GL.ALPHA_BITS])).toBe(8);
      expect(core.invoke('getParameter', [GL.DEPTH_BITS])).toBe(24);
      core.invoke('clearColor', [1, 0, 0, 1]);
      core.invoke('clear', [GL.COLOR_BUFFER_BIT | GL.DEPTH_BUFFER_BIT]);
      core.drainPendingCommands?.();
      expect(state.events.slice(-2)).toEqual(['clear', 'write-texture']);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.events.slice(-2)).toEqual(['draw', 'write-texture']);
      const drawn = state.draws[0].target;
      expect(drawn).toMatchObject({ width: 2, height: 2, isDefault: false, depthGeneration: 1 });
      expect(drawn.depth).not.toBeNull();
      const write = state.operations.at(-1)!;
      expect(write.kind).toBe('write-texture');
      if (write.kind === 'write-texture') expect(state.resources.texture(write.version)).toBe(drawn.color);
      expect(core.captureTarget().color).toBe(drawn.color);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, null]);
      state.setLayout({
        samplers: [{ name: 'u_texture', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }],
      });
      core.invoke('linkProgram', [program]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws[1].textures[0].storage).toBe(drawn.color);
      expect(state.operations.filter((op) => op.kind === 'define-texture')).toHaveLength(1);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, target.framebuffer]);
      core.invoke('deleteRenderbuffer', [target.depth]);
      expect(core.invoke('getParameter', [GL.DEPTH_BITS])).toBe(0);
      expect(core.invoke('checkFramebufferStatus', [GL.FRAMEBUFFER])).toBe(GL.FRAMEBUFFER_COMPLETE);
      expect(state.host.retireDepth).toHaveBeenCalledWith(drawn.depth!.id, 1);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('rejects feedback/incomplete draws and keeps depth/image resize generations distinct', () => {
    const state = setup();
    const { core } = state;
    try {
      state.setLayout({
        samplers: [{ name: 'u_texture', type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }],
      });
      scene(core);
      const target = offscreen(core);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(state.draws).toHaveLength(0);
      core.invoke('bindTexture', [GL.TEXTURE_2D, null]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      expect(state.draws).toHaveLength(1);
      const previous = core.captureTarget();
      core.invoke('bindTexture', [GL.TEXTURE_2D, target.texture]);
      core.invoke('texImage2D', [GL.TEXTURE_2D, 0, GL.RGBA, 4, 4, 0, GL.RGBA, GL.UNSIGNED_BYTE, null]);
      expect(core.invoke('checkFramebufferStatus', [GL.FRAMEBUFFER])).toBe(
        GL.FRAMEBUFFER_INCOMPLETE_DIMENSIONS,
      );
      core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
      expect(core.getError()).toBe(GL.INVALID_FRAMEBUFFER_OPERATION);
      core.invoke('renderbufferStorage', [GL.RENDERBUFFER, GL.DEPTH_COMPONENT16, 4, 4]);
      expect(core.invoke('checkFramebufferStatus', [GL.FRAMEBUFFER])).toBe(GL.FRAMEBUFFER_COMPLETE);
      const current = core.captureTarget();
      expect(previous).toMatchObject({ width: 2, height: 2, depthGeneration: 1 });
      expect(current).toMatchObject({ width: 4, height: 4, depthGeneration: 2 });
      expect(current.color).not.toBe(previous.color);
      state.surface.width = 32;
      state.surface.height = 24;
      expect(core.captureTarget().width).toBe(4);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, null]);
      expect(core.captureTarget()).toMatchObject({ width: 32, height: 24, isDefault: true });
      expect(Array.from(core.invoke('getParameter', [GL.VIEWPORT]) as Int32Array)).toEqual([0, 0, 16, 16]);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('retains deleted resources in unbound FBOs and ignores repeated renderbuffer deletion', () => {
    const state = setup();
    const { core } = state;
    try {
      scene(core);
      const first = offscreen(core);
      const second = core.invoke('createFramebuffer', []);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, second]);
      core.invoke('framebufferTexture2D', [
        GL.FRAMEBUFFER,
        GL.COLOR_ATTACHMENT0,
        GL.TEXTURE_2D,
        first.texture,
        0,
      ]);
      core.invoke('framebufferRenderbuffer', [
        GL.FRAMEBUFFER,
        GL.DEPTH_ATTACHMENT,
        GL.RENDERBUFFER,
        first.depth,
      ]);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, first.framebuffer]);
      core.invoke('deleteTexture', [first.texture]);
      core.invoke('deleteRenderbuffer', [first.depth]);
      expect(core.invoke('isTexture', [first.texture])).toBe(false);
      expect(core.invoke('isRenderbuffer', [first.depth])).toBe(false);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, second]);
      core.invoke('deleteRenderbuffer', [first.depth]);
      expect(
        core.invoke('getFramebufferAttachmentParameter', [
          GL.FRAMEBUFFER,
          GL.DEPTH_ATTACHMENT,
          GL.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME,
        ]),
      ).toEqual(first.depth);
      expect(
        core.invoke('getFramebufferAttachmentParameter', [
          GL.FRAMEBUFFER,
          GL.COLOR_ATTACHMENT0,
          GL.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME,
        ]),
      ).toEqual(first.texture);
      expect(core.invoke('checkFramebufferStatus', [GL.FRAMEBUFFER])).toBe(GL.FRAMEBUFFER_COMPLETE);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      core.drainPendingCommands?.();
      const snapshot = state.draws[0].target;
      core.invoke('deleteFramebuffer', [second]);
      expect(state.host.retireStorage).toHaveBeenCalledWith(snapshot.color);
      expect(state.host.retireDepth).toHaveBeenCalledWith(snapshot.depth!.id, 1);
      expect(snapshot.color).not.toBeNull();
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('reports resource loss neutrally and rejects impossible image byte allocations atomically', () => {
    const state = setup(1, 1024 * 1024, 32768);
    const { core } = state;
    try {
      scene(core);
      const target = offscreen(core, 1, 1);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, null]);
      const before = state.operations.length;
      core.invoke('texImage2D', [
        GL.TEXTURE_2D,
        0,
        GL.RGBA,
        32768,
        32768,
        0,
        GL.RGBA,
        GL.UNSIGNED_BYTE,
        null,
      ]);
      expect(core.getError()).toBe(GL.OUT_OF_MEMORY);
      expect(state.operations).toHaveLength(before);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      const flushes = vi.mocked(state.host.flush).mock.calls.length;
      core.markLost();
      expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
      for (const name of ['isTexture', 'isFramebuffer', 'isRenderbuffer'])
        expect(core.invoke(name, [target.texture])).toBe(false);
      expect(core.invoke('checkFramebufferStatus', [GL.FRAMEBUFFER])).toBe(GL.FRAMEBUFFER_UNSUPPORTED);
      core.invoke('flush', []);
      expect(state.host.flush).toHaveBeenCalledTimes(flushes);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
});

describe('actual Rust readPixels plans', () => {
  function request(overrides: Partial<ReadPixelsRequest> = {}): ReadPixelsRequest {
    return {
      x: 0,
      y: 0,
      width: 3,
      height: 2,
      format: GL.RGBA,
      type: GL.UNSIGNED_BYTE,
      viewType: 'Uint8Array',
      byteLength: 24,
      ...overrides,
    };
  }
  it('advertises abi7 with resource8/readback1', () => {
    const exports = new WebAssembly.Instance(module, {}).exports;
    expect((exports.rf_abi_version as () => number)()).toBe(7);
    expect((exports.rf_resource_protocol_version as () => number)()).toBe(8);
    expect((exports.rf_readback_protocol_version as () => number)()).toBe(1);
  });
  it('rejects old draw snapshots before context initialization', () => {
    const exports = new WebAssembly.Instance(module, {}).exports;
    const instance = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function () {
      return { exports: { ...exports, rf_abi_version: () => 3 } };
    });
    try {
      expect(() => setup()).toThrow('Rust drawing ABI version mismatch; expected 7. Rebuild with pnpm rust:build.');
    } finally {
      instance.mockRestore();
    }
  });
  it('rejects stale modules with explicit rebuild guidance', () => {
    const exports = new WebAssembly.Instance(module, {}).exports;
    const instance = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function () {
      return { exports: { ...exports, rf_readback_protocol_version: () => 0 } };
    });
    try {
      expect(() => setup()).toThrow('Rust readback protocol mismatch. Rebuild with pnpm rust:build.');
    } finally {
      instance.mockRestore();
    }
  });
  it('rejects modules missing the additive readback export', () => {
    const exports = { ...new WebAssembly.Instance(module, {}).exports };
    delete exports.rf_readback_protocol_version;
    const instance = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function () {
      return { exports };
    });
    try {
      expect(() => setup()).toThrow(
        'Rust drawing module requires ABI7/resource8/readback1/DOM upload2 exports. Rebuild with pnpm rust:build.',
      );
    } finally {
      instance.mockRestore();
    }
  });
  it('decodes owned clipped plans and synchronizes the default surface size', () => {
    const { core, surface } = setup();
    try {
      surface.width = 5;
      surface.height = 3;
      const first = core.prepareReadPixels(
        request({ x: -1, y: -2, width: 8, height: 7, byteLength: 224 }),
      )!;
      expect(first).toMatchObject({
        target: { width: 5, height: 3, isDefault: true },
        sourceX: 0,
        sourceY: 0,
        copyWidth: 5,
        copyHeight: 3,
        destinationOffset: 68,
        destinationStride: 32,
        requiredBytes: 224,
      });
      surface.width = 2;
      surface.height = 1;
      expect(core.prepareReadPixels(request())!.target).toMatchObject({ width: 2, height: 1 });
      expect(core.invoke('getParameter', [GL.IMPLEMENTATION_COLOR_READ_FORMAT])).toBe(GL.RGBA);
      expect(core.invoke('getParameter', [GL.IMPLEMENTATION_COLOR_READ_TYPE])).toBe(GL.UNSIGNED_BYTE);
      expect(first.target).toMatchObject({ width: 5, height: 3 });
      expect(first.destinationOffset).toBe(68);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('uses PACK_ALIGNMENT and excludes final-row padding from the required span', () => {
    const { core } = setup();
    try {
      for (const alignment of [1, 2, 4, 8]) {
        core.invoke('pixelStorei', [GL.PACK_ALIGNMENT, alignment]);
        const stride = alignment === 8 ? 16 : 12;
        const byteLength = stride + 12;
        expect(core.prepareReadPixels(request({ byteLength }))).toMatchObject({
          destinationStride: stride,
          requiredBytes: byteLength,
        });
        expect(core.prepareReadPixels(request({ byteLength: byteLength - 1 }))).toBeNull();
        expect(core.getError()).toBe(GL.INVALID_OPERATION);
        expect(core.invoke('getParameter', [GL.PACK_ALIGNMENT])).toBe(alignment);
      }
      expect(
        core.prepareReadPixels(
          request({ width: 0x7fffffff, height: 0x7fffffff, byteLength: Number.MAX_SAFE_INTEGER }),
        ),
      ).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
    } finally {
      core.dispose();
    }
  });
  it('emits no destination copy for outside and zero-size rectangles', () => {
    const { core, surface } = setup();
    try {
      surface.width = 5;
      surface.height = 3;
      for (const overrides of [
        { x: -8 },
        { x: 9 },
        { y: -8 },
        { y: 9 },
        { width: 0, byteLength: 0 },
        { height: 0, byteLength: 0 },
        { x: -0x80000000, width: 0x7fffffff, height: 1, byteLength: 0x7fffffff * 4 },
      ]) {
        expect(core.prepareReadPixels(request(overrides))).toMatchObject({
          copyWidth: 0,
          copyHeight: 0,
          destinationOffset: 0,
        });
      }
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('validates destination brands, null, dimensions and unsupported or invalid pairs', () => {
    const { core } = setup();
    try {
      const cases: [Partial<ReadPixelsRequest>, number][] = [
        [{ viewType: null }, GL.INVALID_VALUE],
        [{ width: -1 }, GL.INVALID_VALUE],
        [{ height: -1 }, GL.INVALID_VALUE],
        [{ viewType: 'Uint16Array' }, GL.INVALID_OPERATION],
        [{ viewType: 'DataView' }, GL.INVALID_OPERATION],
        [{ format: GL.ALPHA }, GL.INVALID_OPERATION],
        [{ format: GL.RGB }, GL.INVALID_OPERATION],
        [{ type: 0x8363 }, GL.INVALID_OPERATION],
        [{ type: 0x8033 }, GL.INVALID_OPERATION],
        [{ type: 0x8034 }, GL.INVALID_OPERATION],
        [{ format: GL.LUMINANCE }, GL.INVALID_ENUM],
        [{ format: GL.LUMINANCE_ALPHA }, GL.INVALID_ENUM],
        [{ type: GL.FLOAT }, GL.INVALID_ENUM],
        [{ type: GL.UNSIGNED_SHORT }, GL.INVALID_ENUM],
        [{ format: 0 }, GL.INVALID_ENUM],
        [{ type: 0 }, GL.INVALID_ENUM],
        [{ viewType: null, format: 0 }, GL.INVALID_VALUE],
        [{ width: -1, format: 0 }, GL.INVALID_ENUM],
        [{ viewType: 'Uint16Array', format: 0 }, GL.INVALID_ENUM],
      ];
      for (const [overrides, error] of cases) {
        expect(core.prepareReadPixels(request(overrides))).toBeNull();
        expect(core.getError()).toBe(error);
      }
      expect(core.prepareReadPixels(request({ viewType: 'Uint8ClampedArray' }))).not.toBeNull();
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('checks framebuffer completeness after spans and reports implementation query errors', () => {
    const { core } = setup();
    try {
      const framebuffer = core.invoke('createFramebuffer', []);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, framebuffer]);
      expect(core.prepareReadPixels(request({ byteLength: 23 }))).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(core.prepareReadPixels(request())).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_FRAMEBUFFER_OPERATION);
      for (const parameter of [GL.IMPLEMENTATION_COLOR_READ_FORMAT, GL.IMPLEMENTATION_COLOR_READ_TYPE]) {
        expect(core.invoke('getParameter', [parameter])).toBeNull();
        expect(core.getError()).toBe(GL.INVALID_OPERATION);
      }
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, null]);
      expect(core.prepareReadPixels(request())).not.toBeNull();
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally {
      core.dispose();
    }
  });
  it('keeps lost and disposed contexts neutral', () => {
    const { core } = setup();
    core.markLost();
    expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
    expect(core.prepareReadPixels(request())).toBeNull();
    expect(core.invoke('getParameter', [GL.IMPLEMENTATION_COLOR_READ_FORMAT])).toBeNull();
    expect(core.getError()).toBe(GL.NO_ERROR);
    core.dispose();
    expect(core.prepareReadPixels(request())).toBeNull();
  });
});

describe('DOM texture source protocol', () => {
  function request(overrides: Partial<DomTextureUploadRequest> = {}): DomTextureUploadRequest {
    return { operation: 'texImage2D', target: GL.TEXTURE_2D, level: 0, internalFormat: GL.RGBA,
      x: 0, y: 0, width: 1, height: 2, format: GL.RGBA, type: GL.UNSIGNED_BYTE, sourceValid: true,
      ...overrides };
  }
  function bind(core: DrawingCore) {
    core.invoke('bindTexture', [GL.TEXTURE_2D, core.invoke('createTexture', [])]);
  }
  function upload(bytes: Uint8Array, source: PixelUpload['source'] = 'dom', viewType = 'Uint8Array'): PixelUpload {
    return { bytes, viewType, source };
  }
  function define(core: DrawingCore, width: number, height: number, data: PixelUpload | null, format: number = GL.RGBA) {
    core.invoke('texImage2D', [GL.TEXTURE_2D, 0, format, width, height, 0, format, GL.UNSIGNED_BYTE, data]);
  }
  it('requires the additive DOM upload capability before initializing context state', () => {
    const exports = new WebAssembly.Instance(module, {}).exports;
    expect((exports.rf_dom_upload_protocol_version as () => number)()).toBe(2);
    for (const version of [0, 1]) {
      const initialize = vi.fn();
      const instance = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function () {
        return { exports: { ...exports, rf_dom_upload_protocol_version: () => version, rf_init: initialize } };
      });
      try {
        expect(() => setup()).toThrow('Rust DOM upload protocol mismatch. Rebuild with pnpm rust:build.');
        expect(initialize).not.toHaveBeenCalled();
      } finally { instance.mockRestore(); }
    }
  });
  it('rejects older modules missing DOM upload exports with rebuild guidance', () => {
    const exports = { ...new WebAssembly.Instance(module, {}).exports };
    delete exports.rf_dom_upload_protocol_version;
    const instance = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function () { return { exports }; });
    try {
      expect(() => setup()).toThrow('Rust drawing module requires ABI7/resource8/readback1/DOM upload2 exports. Rebuild with pnpm rust:build.');
    } finally { instance.mockRestore(); }
  });
  it('prepares owned unpack flags without changing storage or emitting resource operations', () => {
    const { core, operations } = setup();
    try {
      bind(core);
      core.invoke('pixelStorei', [GL.UNPACK_FLIP_Y_WEBGL, 1]);
      core.invoke('pixelStorei', [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1]);
      core.invoke('pixelStorei', [GL.UNPACK_COLORSPACE_CONVERSION_WEBGL, GL.NONE]);
      const plan = core.prepareDomTextureUpload(request());
      expect(plan).toEqual({ flipY: true, premultiplyAlpha: true, colorSpaceConversion: GL.NONE });
      expect(operations).toEqual([]);
      core.invoke('pixelStorei', [GL.UNPACK_FLIP_Y_WEBGL, 0]);
      core.invoke('pixelStorei', [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0]);
      define(core, 1, 1, upload(new Uint8Array([11, 77, 203, 0])));
      const operation = operations.at(-1)!;
      expect(operation.kind).toBe('define-texture');
      if (operation.kind === 'define-texture') {
        expect(operation.version).toMatchObject({ storageGeneration: 1, contentVersion: 1 });
        expect([...operation.data]).toEqual([11, 77, 203, 0]);
      }
      expect(plan).toEqual({ flipY: true, premultiplyAlpha: true, colorSpaceConversion: GL.NONE });
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });
  it('validates source facts before GL parameters and preserves failed preparation state', () => {
    const { core, operations } = setup();
    try {
      expect(core.prepareDomTextureUpload(request({ sourceValid: false, target: 0xbad, width: -1 }))).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(core.prepareDomTextureUpload(request({ target: 0xbad }))).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      expect(core.prepareDomTextureUpload(request())).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      bind(core);
      for (const [overrides, error] of [
        [{ level: -1 }, GL.INVALID_VALUE], [{ width: 4097 }, GL.INVALID_VALUE],
        [{ internalFormat: GL.RGB }, GL.INVALID_OPERATION], [{ format: 0xbad }, GL.INVALID_ENUM],
        [{ type: GL.FLOAT }, GL.INVALID_ENUM], [{ operation: 'texSubImage2D' }, GL.INVALID_OPERATION],
      ] as [Partial<DomTextureUploadRequest>, number][]) {
        expect(core.prepareDomTextureUpload(request(overrides))).toBeNull();
        expect(core.getError()).toBe(error);
      }
      expect(operations).toEqual([]);
      expect(core.prepareDomTextureUpload(request())).toEqual({ flipY: false, premultiplyAlpha: false,
        colorSpaceConversion: GL.BROWSER_DEFAULT_WEBGL });
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });
  it('rejects lost sources after availability and dimensions without changing destination versions', () => {
    const { core, operations } = setup();
    try {
      bind(core);
      define(core, 2, 2, null);
      for (const operation of ['texImage2D', 'texSubImage2D'] as const) {
        const lost = request({ operation, sourceContextLost: true });
        for (const target of [GL.TEXTURE_2D, 0xbad]) {
          expect(core.prepareDomTextureUpload({ ...lost, target })).toBeNull();
          expect(core.getError()).toBe(GL.INVALID_OPERATION);
          expect(operations).toHaveLength(1);
        }
        for (const overrides of [{ sourceValid: false }, { width: 0 }, { height: Number.NaN }]) {
          expect(core.prepareDomTextureUpload({ ...lost, ...overrides, target: 0xbad })).toBeNull();
          expect(core.getError()).toBe(GL.INVALID_VALUE);
          expect(operations).toHaveLength(1);
        }
        expect(core.prepareDomTextureUpload({ ...lost, sourceContextLost: false, target: 0xbad })).toBeNull();
        expect(core.getError()).toBe(GL.INVALID_ENUM);
        expect(core.prepareDomTextureUpload(request({ operation }))).not.toBeNull();
        expect(core.prepareDomTextureUpload({ ...lost, sourceContextLost: false })).not.toBeNull();
        expect(core.getError()).toBe(GL.NO_ERROR);
        expect(operations).toHaveLength(1);
      }
      core.invoke('texSubImage2D', [GL.TEXTURE_2D, 0, 0, 0, 1, 2, GL.RGBA, GL.UNSIGNED_BYTE,
        upload(new Uint8Array(8))]);
      const update = operations.at(-1)!;
      if (update.kind !== 'update-texture') throw new Error('Missing destination update.');
      expect(update.previous).toMatchObject({ storageGeneration: 1, contentVersion: 1 });
      expect(update.version).toMatchObject({ storageGeneration: 1, contentVersion: 2 });
      expect(operations).toHaveLength(2);
      expect(core.getError()).toBe(GL.NO_ERROR);
      core.markLost();
      expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
      expect(core.prepareDomTextureUpload(request({ sourceContextLost: true }))).toBeNull();
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });
  it('consumes tight DOM rows for every unpack alignment and retains legacy padded rows', () => {
    const { core, operations } = setup();
    try {
      bind(core);
      for (const alignment of [1, 2, 4, 8]) {
        core.invoke('pixelStorei', [GL.UNPACK_ALIGNMENT, alignment]);
        const bytes = new Uint8Array([11, 77, 203, 0, 201, 109, 19, 1]);
        define(core, 1, 2, upload(bytes, 'dom', 'Uint8ClampedArray'));
        bytes.fill(0);
        const operation = operations.at(-1)!;
        if (operation.kind !== 'define-texture') throw new Error('Missing DOM texture definition.');
        expect([...operation.data]).toEqual([11, 77, 203, 0, 201, 109, 19, 1]);
        expect(core.getError()).toBe(GL.NO_ERROR);
      }
      const count = operations.length;
      define(core, 1, 2, { bytes: new Uint8Array(8), viewType: 'Uint8Array' });
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(operations).toHaveLength(count);
      define(core, 1, 2, { bytes: new Uint8Array(12), viewType: 'Uint8Array' });
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(operations).toHaveLength(count + 1);
    } finally { core.dispose(); }
  });
  it('applies DOM premultiplication before five-format conversion and skips converted inputs', () => {
    const { core, operations } = setup();
    try {
      bind(core);
      core.invoke('pixelStorei', [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1]);
      for (const [format, expected] of [
        [GL.RGBA, [100, 50, 25, 128]], [GL.RGB, [100, 50, 25, 255]],
        [GL.ALPHA, [0, 0, 0, 128]], [GL.LUMINANCE, [100, 100, 100, 255]],
        [GL.LUMINANCE_ALPHA, [100, 100, 100, 128]],
      ] as const) {
        define(core, 1, 1, upload(new Uint8Array([200, 100, 50, 128])), format);
        const operation = operations.at(-1)!;
        if (operation.kind !== 'define-texture') throw new Error('Missing DOM definition.');
        expect([...operation.data]).toEqual(expected);
        expect(core.getError()).toBe(GL.NO_ERROR);
      }
      core.invoke('pixelStorei', [GL.UNPACK_FLIP_Y_WEBGL, 1]);
      define(core, 1, 2, upload(new Uint8Array([11, 77, 203, 0, 200, 100, 50, 128])));
      const operation = operations.at(-1)!;
      if (operation.kind !== 'define-texture') throw new Error('Missing DOM flip definition.');
      expect([...operation.data]).toEqual([100, 50, 25, 128, 0, 0, 0, 0]);
      define(core, 1, 2, upload(operation.data, 'dom-converted'));
      const converted = operations.at(-1)!;
      if (converted.kind !== 'define-texture') throw new Error('Missing converted DOM definition.');
      expect([...converted.data]).toEqual([...operation.data]);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });
  it('updates DOM content versions and rejects malformed payloads without resource mutation', () => {
    const { core, operations } = setup();
    try {
      bind(core);
      define(core, 2, 2, null);
      expect(core.prepareDomTextureUpload(request({ operation: 'texSubImage2D', x: 1 }))).not.toBeNull();
      const bytes = new Uint8Array([11, 77, 203, 0, 201, 109, 19, 1]);
      core.invoke('pixelStorei', [GL.UNPACK_ALIGNMENT, 8]);
      core.invoke('texSubImage2D', [GL.TEXTURE_2D, 0, 1, 0, 1, 2, GL.RGBA, GL.UNSIGNED_BYTE, upload(bytes)]);
      bytes.fill(0);
      const operation = operations.at(-1)!;
      if (operation.kind !== 'update-texture') throw new Error('Missing DOM update.');
      expect(operation.version).toMatchObject({ storageGeneration: 1, contentVersion: 2 });
      expect([...operation.data]).toEqual([11, 77, 203, 0, 201, 109, 19, 1]);
      const count = operations.length;
      for (const data of [upload(new Uint8Array(7)), upload(new Uint8Array(8), 'dom', 'Float32Array')]) {
        core.invoke('texSubImage2D', [GL.TEXTURE_2D, 0, 1, 0, 1, 2, GL.RGBA, GL.UNSIGNED_BYTE, data]);
        expect(core.getError()).toBe(GL.INVALID_OPERATION);
        expect(operations).toHaveLength(count);
      }
      expect(() => core.invoke('texImage2D', [GL.TEXTURE_2D, 0, GL.RGBA, 1, 1, 0, GL.RGBA,
        GL.UNSIGNED_BYTE, { bytes: new Uint8Array(4), viewType: 'Uint8Array', source: 'unknown' }])).toThrow(TypeError);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(operations).toHaveLength(count);
      core.markLost();
      expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
      expect(core.prepareDomTextureUpload(request({ sourceValid: false }))).toBeNull();
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });
});

describe('CubeMap resource8 protocol', () => {
  function bind(core: DrawingCore, target: number = GL.TEXTURE_CUBE_MAP) {
    const texture = core.invoke('createTexture', []);
    core.invoke('bindTexture', [target, texture]);
    return texture;
  }
  function define(core: DrawingCore, target: number, size: number, format: number = GL.RGBA,
    bytes: number[] | null = null) {
    core.invoke('texImage2D', [target, 0, format, size, size, 0, format, GL.UNSIGNED_BYTE,
      bytes ? { bytes: new Uint8Array(bytes), viewType: 'Uint8Array' } : null]);
  }
  function faces(core: DrawingCore, size = 1, format: number = GL.RGBA) {
    for (const face of CUBE_FACES) define(core, face, size, format);
  }
  function sampled(types: number[] = [GL.SAMPLER_CUBE]) {
    const state = setup();
    state.setLayout({ samplers: types.map((type, index) => ({ name: `u_tex${index}`, type, size: 1,
      samplerBinding: index * 2, textureBinding: index * 2 + 1 })) });
    const program = scene(state.core).program;
    return { ...state, program };
  }
  function draw(state: ReturnType<typeof setup>, count = 3) {
    state.core.invoke('drawArrays', [GL.TRIANGLES, 0, count]);
    state.core.drainPendingCommands?.();
    return state.draws.at(-1)?.textures[0];
  }

  it('rejects resource2 modules before state initialization', () => {
    const exports = new WebAssembly.Instance(module, {}).exports;
    const initialize = vi.fn();
    const instance = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function () {
      return { exports: { ...exports, rf_resource_protocol_version: () => 2, rf_init: initialize } };
    });
    try {
      expect(() => setup()).toThrow('Rust resource protocol mismatch. Rebuild with pnpm rust:build.');
      expect(initialize).not.toHaveBeenCalled();
    } finally { instance.mockRestore(); }
  });

  it('fixes first binding targets and preserves independent bindings across units', () => {
    const { core } = setup();
    try {
      const cube = core.invoke('createTexture', []);
      core.invoke('bindTexture', [CUBE_FACES[0], cube]);
      expect(core.getError()).toBe(GL.INVALID_ENUM);
      expect(core.invoke('isTexture', [cube])).toBe(false);
      core.invoke('bindTexture', [GL.TEXTURE_CUBE_MAP, cube]);
      const twoD = bind(core, GL.TEXTURE_2D);
      core.invoke('bindTexture', [GL.TEXTURE_2D, cube]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(core.invoke('getParameter', [GL.TEXTURE_BINDING_2D])).toEqual(twoD);
      expect(core.invoke('getParameter', [GL.TEXTURE_BINDING_CUBE_MAP])).toEqual(cube);
      expect(core.invoke('getParameter', [GL.MAX_CUBE_MAP_TEXTURE_SIZE])).toBe(4096);
      core.invoke('activeTexture', [GL.TEXTURE0 + 1]);
      expect(core.invoke('getParameter', [GL.TEXTURE_BINDING_CUBE_MAP])).toBeNull();
      core.invoke('bindTexture', [GL.TEXTURE_CUBE_MAP, cube]);
      core.invoke('deleteTexture', [cube]);
      for (const unit of [0, 1]) {
        core.invoke('activeTexture', [GL.TEXTURE0 + unit]);
        expect(core.invoke('getParameter', [GL.TEXTURE_BINDING_CUBE_MAP])).toBeNull();
      }
      core.invoke('bindTexture', [GL.TEXTURE_CUBE_MAP, cube]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      core.invoke('activeTexture', [GL.TEXTURE0]);
      expect(core.invoke('getParameter', [GL.TEXTURE_BINDING_2D])).toEqual(twoD);
    } finally { core.dispose(); }
  });

  it('serializes all six face identities and normalizes each logical format', () => {
    const state = sampled();
    const { core, operations } = state;
    try {
      bind(core);
      for (const [format, bytes, expected] of [
        [GL.RGBA, [11, 77, 203, 0], [11, 77, 203, 0]],
        [GL.RGB, [11, 77, 203], [11, 77, 203, 255]],
        [GL.ALPHA, [77], [0, 0, 0, 77]],
        [GL.LUMINANCE, [77], [77, 77, 77, 255]],
        [GL.LUMINANCE_ALPHA, [77, 127], [77, 77, 77, 127]],
      ] as const) {
        for (const face of CUBE_FACES) {
          define(core, face, 1, format, [...bytes]);
          const operation = operations.at(-1)!;
          if (operation.kind !== 'define-texture') throw new Error('Missing face definition.');
          expect(operation.version).toMatchObject({ imageTarget: face, level: 0 });
          expect([...operation.data]).toEqual(expected);
        }
        const binding = draw(state)!;
        expect(binding).toMatchObject({ dimension: 'cube', storage: null });
        expect(binding.cubeFaces).toHaveLength(6);
        expect(binding.cubeFaces!.map(face => face.reference?.imageTarget)).toEqual(CUBE_FACES);
      }
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });

  it('keeps incomplete cube views typed and recomputes completeness from every face and parameter', () => {
    const state = sampled();
    const { core } = state;
    try {
      bind(core);
      expect(draw(state)).toMatchObject({ dimension: 'cube', storage: null });
      expect(draw(state)!.cubeFaces).toBeUndefined();
      faces(core);
      expect(draw(state)!.cubeFaces).toHaveLength(6);
      define(core, CUBE_FACES[2], 0);
      expect(draw(state)!.cubeFaces).toBeUndefined();
      faces(core, 2);
      expect(draw(state)!.cubeFaces).toBeUndefined();
      core.invoke('texParameteri', [GL.TEXTURE_CUBE_MAP, GL.TEXTURE_MIN_FILTER, GL.LINEAR]);
      expect(draw(state)!.cubeFaces).toHaveLength(6);
      define(core, CUBE_FACES[3], 1);
      expect(draw(state)!.cubeFaces).toBeUndefined();
      faces(core, 3);
      expect(draw(state)!.cubeFaces).toBeUndefined();
      for (const parameter of [GL.TEXTURE_WRAP_S, GL.TEXTURE_WRAP_T])
        core.invoke('texParameteri', [GL.TEXTURE_CUBE_MAP, parameter, GL.CLAMP_TO_EDGE]);
      expect(draw(state)!.cubeFaces).toHaveLength(6);
      define(core, CUBE_FACES[4], 3, GL.RGB);
      expect(draw(state)!.cubeFaces).toBeUndefined();
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });

  it('owns rectangular updates, preserves prior draws, and retires all face records', () => {
    const state = sampled();
    const { core, operations } = state;
    try {
      const cube = bind(core);
      faces(core, 2);
      core.invoke('texParameteri', [GL.TEXTURE_CUBE_MAP, GL.TEXTURE_MIN_FILTER, GL.NEAREST]);
      const previous = draw(state)!;
      const oldFaces = previous.cubeFaces!.slice();
      const bytes = new Uint8Array(8).fill(77);
      core.invoke('texSubImage2D', [CUBE_FACES[1], 0, 1, 0, 1, 2, GL.RGBA, GL.UNSIGNED_BYTE,
        { bytes, viewType: 'Uint8Array' }]);
      bytes.fill(0);
      const update = operations.at(-1)!;
      if (update.kind !== 'update-texture') throw new Error('Missing cube update.');
      expect(update.previous).toEqual(oldFaces[1]!.reference);
      expect(update.version).toMatchObject({ imageTarget: CUBE_FACES[1], level: 0,
        storageGeneration: 1, contentVersion: 2 });
      expect([...update.data]).toEqual(Array(8).fill(77));
      const current = draw(state)!;
      expect(current.cubeFaces![1]).not.toBe(oldFaces[1]);
      for (const face of [0, 2, 3, 4, 5]) expect(current.cubeFaces![face]).toBe(oldFaces[face]);
      const count = operations.length;
      core.invoke('texImage2D', [CUBE_FACES[1], 0, GL.RGBA, 1, 2, 0, GL.RGBA, GL.UNSIGNED_BYTE, null]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(operations).toHaveLength(count);
      core.invoke('deleteTexture', [cube]);
      const retired = operations.slice(count);
      expect(retired).toHaveLength(6);
      expect(retired.map(operation => operation.kind)).toEqual(Array(6).fill('retire-texture'));
      expect(retired.map(operation => operation.kind === 'retire-texture' ? operation.version : null))
        .toEqual(current.cubeFaces!.map(face => face.reference));
      expect(previous.cubeFaces).toEqual(oldFaces);
      expect(draw(state)!.cubeFaces).toBeUndefined();
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });

  it('rejects mixed sampler unit types at validation and zero-count draws', () => {
    const state = sampled([GL.SAMPLER_2D, GL.SAMPLER_CUBE]);
    const { core, program, draws } = state;
    try {
      core.invoke('validateProgram', [program]);
      expect(core.invoke('getProgramParameter', [program, GL.VALIDATE_STATUS])).toBe(false);
      draw(state, 0);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(draws).toEqual([]);
      const location = core.invoke('getUniformLocation', [program, 'u_tex1']);
      core.invoke('uniform1i', [location, 1]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      core.invoke('uniform1i', [location, 32]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(core.invoke('getUniform', [program, location])).toBe(1);
      core.invoke('validateProgram', [program]);
      expect(core.invoke('getProgramParameter', [program, GL.VALIDATE_STATUS])).toBe(true);
      draw(state);
      expect(draws[0]!.textures[0]!.dimension).toBeUndefined();
      expect(draws[0]!.textures[1]).toMatchObject({ dimension: 'cube', storage: null });
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });

  it('rejects cube objects as 2D FBO images and queries legal cube attachments', () => {
    const { core } = setup();
    try {
      const twoD = bind(core, GL.TEXTURE_2D);
      define(core, GL.TEXTURE_2D, 1);
      const cube = bind(core);
      const framebuffer = core.invoke('createFramebuffer', []);
      core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, framebuffer]);
      core.invoke('framebufferTexture2D', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, twoD, 0]);
      core.invoke('framebufferTexture2D', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, cube, 0]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(core.invoke('getFramebufferAttachmentParameter', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0,
        GL.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME])).toEqual(twoD);
      core.invoke('framebufferTexture2D', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, CUBE_FACES[0], cube, 0]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(core.invoke('getFramebufferAttachmentParameter', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0,
        GL.FRAMEBUFFER_ATTACHMENT_OBJECT_NAME])).toEqual(cube);
      expect(core.invoke('getFramebufferAttachmentParameter', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0,
        GL.FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE])).toBe(CUBE_FACES[0]);
      core.invoke('framebufferTexture2D', [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, CUBE_FACES[0], null, 0]);
      expect(core.invoke('checkFramebufferStatus', [GL.FRAMEBUFFER])).toBe(GL.FRAMEBUFFER_INCOMPLETE_MISSING_ATTACHMENT);
    } finally { core.dispose(); }
  });

  it('prepares and transforms DOM face data while retaining legacy 2D version shapes', () => {
    const { core, operations } = setup();
    try {
      bind(core, GL.TEXTURE_2D);
      define(core, GL.TEXTURE_2D, 1);
      const legacy = operations[0]!;
      if (legacy.kind !== 'define-texture') throw new Error('Missing 2D image.');
      expect(legacy.version.imageTarget).toBeUndefined();
      expect(legacy.version.level).toBeUndefined();
      bind(core);
      const request: DomTextureUploadRequest = { operation: 'texImage2D', target: CUBE_FACES[2], level: 0,
        internalFormat: GL.RGBA, x: 0, y: 0, width: 1, height: 2, format: GL.RGBA,
        type: GL.UNSIGNED_BYTE, sourceValid: true };
      expect(core.prepareDomTextureUpload(request)).toBeNull();
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      core.invoke('pixelStorei', [GL.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1]);
      expect(core.prepareDomTextureUpload({ ...request, height: 1 })).not.toBeNull();
      core.invoke('texImage2D', [CUBE_FACES[2], 0, GL.RGBA, 1, 1, 0, GL.RGBA, GL.UNSIGNED_BYTE,
        { bytes: new Uint8Array([200, 100, 50, 128]), viewType: 'Uint8Array', source: 'dom' }]);
      const operation = operations.at(-1)!;
      if (operation.kind !== 'define-texture') throw new Error('Missing DOM face image.');
      expect(operation.version).toMatchObject({ imageTarget: CUBE_FACES[2], level: 0 });
      expect([...operation.data]).toEqual([100, 50, 25, 128]);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });
});

it('retains owned vertex bytes and drain-local executable and default-target caches through nested draws', () => {
  const state = setup();
  const { core, host, draws, surface } = state;
  try {
    state.setLayout({
      vertexUniformBufferSize: 16, fragmentUniformBufferSize: 0,
      uniforms: [{ name: 'u_value', type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: null,
        arrayStride: 0, matrixStride: 0 }],
    });
    const { program } = scene(core);
    const loc = core.invoke('getUniformLocation', [program, 'u_value']);
    const lookups = vi.spyOn(state.compiler, 'executable');
    const draw = (value: number) => {
      core.invoke('uniform1f', [loc, value]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
    };
    const record = vi.mocked(host.draw).getMockImplementation()!;
    vi.mocked(host.draw).mockImplementationOnce(op => {
      record(op);
      surface.width = 32;
      draw(3);
      expect(core.getError()).toBe(GL.NO_ERROR);
    });
    draw(1);
    draw(2);
    expect(core.getError()).toBe(GL.NO_ERROR);
    draw(4);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(lookups).toHaveBeenCalledTimes(3);
    expect(draws.map(d => new DataView(d.vertexUniforms.buffer, d.vertexUniforms.byteOffset).getFloat32(0, true)))
      .toEqual([1, 3, 2, 4]);
    expect(draws.map(d => d.target.width)).toEqual([16, 32, 16, 32]);
    expect(draws[0].target).toBe(draws[2].target);
    expect(draws[1].target).not.toBe(draws[3].target);
    expect(Object.isFrozen(draws[0].target)).toBe(true);
    expect(draws[0].vertexUniforms.buffer).toBe(draws[2].vertexUniforms.buffer);
    expect(draws[0].vertexUniforms.buffer).not.toBe(draws[1].vertexUniforms.buffer);
    for (const d of draws) {
      expect(d.fragmentUniforms).toBe(draws[0].fragmentUniforms);
      expect(d.fragmentUniforms).toHaveLength(0);
    }
  } finally { core.dispose(); }
});

it('retains a local compact scalar when a genuine foreign location has the same slot and generation', () => {
  const prepared = prepareRustDrawingCores(module);
  const states = [setup(31, undefined, undefined, undefined, prepared), setup(32, undefined, undefined, undefined, prepared)];
  try {
    const linked = states.map(state => {
      state.setLayout({
        vertexUniformBufferSize: 16, fragmentUniformBufferSize: 0,
        uniforms: [{ name: 'u_value', type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: null,
          arrayStride: 0, matrixStride: 0 }],
      });
      const { program } = scene(state.core);
      return { program, loc: state.core.invoke('getUniformLocation', [program, 'u_value']) as LogicalHandle };
    });
    const [{ core }, peer] = states as [typeof states[number], typeof states[number]];
    const [local, foreign] = linked as [typeof linked[number], typeof linked[number]];
    expect(foreign.loc).toMatchObject({ slot: local.loc.slot, generation: local.loc.generation });
    core.uniform1f!(local.loc, -0);
    peer.core.uniform1f!(foreign.loc, Infinity);
    core.uniform1f!(foreign.loc, 7);
    core.uniform1f!(null, 8);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(core.invoke('getUniform', [local.program, local.loc])).toBe(-0);
    expect(peer.core.invoke('getUniform', [foreign.program, foreign.loc])).toBe(Infinity);
    expect(peer.core.getError()).toBe(GL.NO_ERROR);
  } finally {
    for (const { core } of states) core.dispose();
  }
});

it('checks the skipped inactive fragment length against the draw record boundary', () => {
  const { state } = observeBatchDraws(() => setup(), {
    drawRecord(records, offset, size) {
      // This fixture has a 16-byte dummy stage and an empty texture group.
      records.setUint32(offset + 8 + size - 24, 0xffff_ffff, true);
    },
  });
  const { core, draws } = state;
  try {
    state.setLayout({ uniforms: [], fragmentUniformBufferSize: 0 });
    scene(core);
    core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
    expect(() => core.getError()).toThrow(/truncated Rust drawing reply/i);
    expect(draws).toHaveLength(0);
  } finally { core.dispose(); }
});

it('emits the main release RFD8 bytes with the old mask for a mixed hot FIFO and a fresh drain', () => {
  const hash = createHash('sha256');
  const { state } = observeBatchDraws(() => setup(), {
    supported: 7,
    drawRecord(records, offset, size) {
      hash.update(new Uint8Array(records.buffer, records.byteOffset + offset, 8 + size));
    },
  });
  const { core, draws } = state;
  try {
    state.setLayout({
      vertexUniformBufferSize: 32, fragmentUniformBufferSize: 32,
      uniforms: [
        { name: 'u_scalar', type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: 12, arrayStride: 0, matrixStride: 0 },
        { name: 'u_vec', type: GL.FLOAT_VEC3, size: 1, vertexOffset: 4, fragmentOffset: 16, arrayStride: 0, matrixStride: 0 },
      ],
    });
    const { program } = scene(core);
    const scalar = core.invoke('getUniformLocation', [program, 'u_scalar']);
    const vector = core.invoke('getUniformLocation', [program, 'u_vec']);
    core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, core.createBuffer());
    core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2]), GL.STATIC_DRAW);
    core.invoke('uniform1f', [scalar, -0]);
    core.invoke('uniform3fv', [vector, new Float32Array([1, -0, Infinity])]);
    core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
    core.invoke('uniform3fv', [null, new Float32Array(6)]);
    core.invoke('drawArrays', [GL.TRIANGLES, 1, 2]);
    core.invoke('uniform1f', [scalar, 8.25]);
    core.invoke('drawElements', [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, 0]);
    core.invoke('drawElements', [GL.TRIANGLES, 2, GL.UNSIGNED_BYTE, 0]);
    expect(core.getError()).toBe(GL.NO_ERROR);
    core.invoke('drawElements', [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, 0]);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(draws).toHaveLength(5);
    // Captured from the unmodified main release, 24c856a13f49…
    expect(hash.digest('hex')).toBe('7f9070b1169ba58af22bb0a698b2a43a14dd7392d05243cd92d7cb6cfb3a6ed2');
  } finally { core.dispose(); }
});

it('does not hide a missing executable released during a nested drain', () => {
  const { core, host, draws } = setup();
  try {
    const { program } = scene(core);
    const draw = () => core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
    const record = vi.mocked(host.draw).getMockImplementation()!;
    vi.mocked(host.draw).mockImplementationOnce(op => {
      record(op);
      core.invoke('useProgram', [null]);
      core.invoke('deleteProgram', [program]);
    });
    draw();
    draw();
    expect(() => core.getError()).toThrow(/missing artifact/);
    expect(draws).toHaveLength(1);
  } finally { core.dispose(); }
});

function runCapable() {
  return WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_optional_capabilities');
}

function makeRunScene(state: ReturnType<typeof setup>) {
  const { core } = state;
  state.setLayout({
    vertexUniformBufferSize: 16, fragmentUniformBufferSize: 16,
    uniforms: [
      { name: 'v', type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: null, arrayStride: 0, matrixStride: 0 },
      { name: 'f', type: GL.FLOAT, size: 1, vertexOffset: null, fragmentOffset: 0, arrayStride: 0, matrixStride: 0 },
    ],
  });
  const { program } = scene(core);
  const v = core.invoke('getUniformLocation', [program, 'v']);
  const f = core.invoke('getUniformLocation', [program, 'f']);
  return {
    program,
    fragment(value: number) { core.invoke('uniform1f', [f, value]); },
    draw(value: number, count = 3) {
      core.invoke('uniform1f', [v, value]);
      core.invoke('drawArrays', [GL.TRIANGLES, 0, count]);
    },
    bare() { core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]); },
  };
}

function firstFloat(bytes: Uint8Array, offset = 0) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(offset, true);
}

for (const bulk of [false, true]) it(`keeps full → run → ordinary order and fragment anchors (drawRun=${bulk})`, ({ skip }) => {
  if (!runCapable()) skip();
  const { state, batches } = observeBatchDraws(() => setup(), { runs: true });
  const { core, host, draws, events } = state;
  try {
    const { draw, fragment } = makeRunScene(state);
    if (bulk) {
      host.drawRun = vi.fn((template, rows, stride, count) => {
        expect(rows).toHaveLength(count * stride);
        host.draw(template);
        for (let row = 0; row < count; row++)
          host.draw({ ...template, vertexUniforms: rows.subarray(row * stride, (row + 1) * stride) });
      });
    }
    fragment(9);
    draw(1, 2);
    draw(2); draw(3); draw(4);
    draw(5, 2);
    draw(6, 1);
    core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
    fragment(8);
    draw(7); draw(8);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(batches.at(-1)).toMatchObject({ supported: 31, kinds: [1, 6, 1, 1, 2, 6], tags: [8, 8, 0xb08] });
    expect(events).toEqual(['draw', 'draw', 'draw', 'draw', 'draw', 'draw', 'clear', 'draw', 'draw']);
    expect(draws.map(d => firstFloat(d.vertexUniforms))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(draws.map(d => firstFloat(d.fragmentUniforms))).toEqual([9, 9, 9, 9, 9, 9, 8, 8]);
    expect(draws.map(d => !!d.fragmentUniformUnchanged)).toEqual([false, false, false, false, false, true, false, false]);
    if (bulk) expect(host.drawRun).toHaveBeenCalledTimes(2);
  } finally { core.dispose(); }
});

it('cuts runs on skipped draws, repeated GL errors, VAO acknowledgments and releases', ({ skip }) => {
  if (!runCapable()) skip();
  const { state, batches } = observeBatchDraws(() => setup(), { runs: true });
  try {
    const { core, draws } = state;
    const run = makeRunScene(state);
    core.invoke('enableVertexArrayObjects', []);
    core.invoke('deleteProgram', [run.program]); // Retained while current.
    run.draw(1); run.draw(2);
    run.draw(98, 0);
    run.draw(3); run.draw(4);
    core.invoke('uniform1f', [{ kind: 'uniform-location', contextId: 9, slot: 1, generation: 1 }, 0]);
    run.draw(5); run.draw(6);
    core.invoke('uniform1f', [{ kind: 'uniform-location', contextId: 9, slot: 1, generation: 1 }, 0]);
    run.draw(7); run.draw(8);
    expect(core.enqueueVertexArrayBind?.(null, accepted => expect(accepted).toBe(true))).toBe(true);
    run.draw(9); run.draw(10);
    core.invoke('useProgram', [null]); // Releases the current deleted executable.
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(batches.at(-1)!.kinds).toEqual([6, 6, 6, 6, 5, 6, 4]);
    expect(draws.map(d => firstFloat(d.vertexUniforms))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  } finally { state.core.dispose(); }
});

it('keeps owned run rows and retired geometry through a capacity drain, memory growth and nested replay', ({ skip }) => {
  if (!runCapable()) skip();
  let memory!: WebAssembly.Memory;
  const { state, batches } = observeBatchDraws(() => setup(), { runs: true, memory: value => { memory = value; } });
  const { core, host, draws } = state;
  try {
    const run = makeRunScene(state);
    core.invoke('enableVertexArrayObjects', []);
    const vao = core.invoke('createVertexArrayOES', []);
    core.invoke('bindVertexArrayOES', [vao]);
    const retired = core.createBuffer()!;
    core.bindBuffer(GL.ARRAY_BUFFER, retired);
    core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24).fill(73), GL.STATIC_DRAW);
    core.invoke('vertexAttribPointer', [0, 2, GL.FLOAT, false, 0, 0]);
    core.invoke('enableVertexAttribArray', [0]);
    core.invoke('bindVertexArrayOES', [null]);
    core.deleteBuffer(retired);
    core.invoke('bindVertexArrayOES', [vao]);
    const record = vi.mocked(host.draw).getMockImplementation()!;
    vi.mocked(host.draw).mockImplementationOnce(op => {
      record(op);
      memory.grow(1);
      core.invoke('bindVertexArrayOES', [null]);
      run.bare();
      expect(core.getError()).toBe(GL.NO_ERROR);
      core.invoke('bindVertexArrayOES', [vao]);
    });
    const drawCount = 2700;
    const compactScalar = WebAssembly.Module.exports(module).some(entry => entry.name === 'rf_batch_uniform1f_local_opcode');
    const firstDrain = Math.floor((128 * 1024) / (compactScalar ? 52 : 60));
    for (let i = 0; i < drawCount; i++) run.draw(i);
    core.invoke('bindVertexArrayOES', [null]);
    core.invoke('deleteVertexArrayOES', [vao]);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(batches.filter(b => b.kinds.includes(6)).length).toBeGreaterThan(1);
    expect(draws.map(d => firstFloat(d.vertexUniforms))).toEqual(
      [0, firstDrain, ...Array.from({ length: drawCount - 1 }, (_, i) => i + 1)],
    );
    expect(draws.filter((_, i) => i !== 1).every(d => d.attributes[0].data?.[0] === 73)).toBe(true);
    expect(core.createBuffer()).toMatchObject({ slot: retired.slot, generation: retired.generation + 1 });
  } finally { core.dispose(); }
});

const badRuns = [
  ['zero rows', (p: DataView, _t: number, e: number) => p.setUint32(e, 0, true)],
  ['overflow rows', (p: DataView, _t: number, e: number) => p.setUint32(e, 0xffff_ffff, true)],
  ['overflow stride', (p: DataView, _t: number, e: number) => p.setUint32(e + 4, 0xffff_fffc, true)],
  ['truncated slab', (p: DataView, _t: number, e: number) => p.setUint32(e + 4, 32, true)],
  ['overlong template', (p: DataView, t: number) => p.setUint32(t - 4, 0xffff_ffff, true)],
  ['truncated template', (p: DataView, t: number) => p.setUint32(t - 4, 8, true)],
  ['bad flags', (p: DataView, t: number) => p.setUint32(t + 4, 0x108, true)],
  ['unknown executable', (p: DataView, t: number) => p.setUint32(t + 8, 0xffff_ffff, true)],
  ['foreign executable', (p: DataView, t: number) => p.setUint32(t + 12, 12, true)],
  ['bad target', (p: DataView, t: number) => p.setUint32(t + 40, 0, true)],
  ['bad fragment length', (p: DataView, _t: number, e: number) => p.setUint32(e - 24, 8, true)],
] as const;
for (const [label, mutate] of badRuns) it(`rejects a kind-6 record with ${label} before execution`, ({ skip }) => {
  if (!runCapable()) skip();
  const { state } = observeBatchDraws(() => setup(), {
    runs: true,
    runRecord(records, offset) {
      const template = offset + 12;
      mutate(records, template, template + records.getUint32(offset + 8, true));
    },
  });
  const { core, host } = state;
  try {
    host.drawRun = vi.fn();
    const run = makeRunScene(state);
    run.draw(1); run.draw(2);
    expect(() => core.getError()).toThrow(/Rust|missing artifact/);
    expect(host.draw).not.toHaveBeenCalled();
    expect(host.drawRun).not.toHaveBeenCalled();
  } finally { core.dispose(); }
});

it('starts a new full template after a program release and rejects a following stale reference', ({ skip }) => {
  if (!runCapable()) skip();
  let corrupt = false;
  const { state, batches } = observeBatchDraws(() => setup(), {
    runs: true,
    editTag: tag => corrupt ? tag | 0x800 : tag,
  });
  const { core, draws } = state;
  try {
    const first = makeRunScene(state);
    const second = makeRunScene(state);
    core.invoke('useProgram', [first.program]);
    core.getError();
    core.invoke('deleteProgram', [first.program]);
    first.draw(1); first.draw(2);
    core.invoke('useProgram', [second.program]);
    second.draw(3); second.draw(4);
    second.draw(5, 2);
    corrupt = true;
    expect(() => core.getError()).toThrow(/Missing Rust batch fragment uniform reference/);
    expect(batches.at(-1)!.kinds).toEqual([6, 4, 6, 1]);
    expect(draws.map(d => firstFloat(d.vertexUniforms))).toEqual([1, 2, 3, 4]);
    expect(draws[0].program).not.toBe(draws[3].program);
  } finally { core.dispose(); }
});

function rangeCapable() {
  const capability = new WebAssembly.Instance(module).exports.rf_batch_optional_capabilities;
  return typeof capability === 'function' && !!(capability() & 32);
}

it('publishes clean and dirty range rows in FIFO order through a host prefix decline', ({ skip }) => {
  if (!rangeCapable()) skip();
  const records: number[][] = [];
  const { state, batches } = observeBatchDraws(() => setup(), { ranges: true,
    rangeRecord(view, at, bytes) { records.push([bytes, view.getUint32(at + 8, true), view.getUint32(at + 12, true)]); },
  });
  const { core, host, draws, events } = state;
  try {
    const run = makeRunScene(state);
    core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(8 * 16), GL.STATIC_DRAW);
    const repeat = vi.fn<NonNullable<SemanticHost['drawRangeRepeat']>>((_, first) => {
      events.push('repeat ' + first);
      return first !== 0;
    });
    host.drawRangeRepeat = repeat;
    const draw = (first: number, count: number) => core.invoke('drawArrays', [GL.TRIANGLES, first, count]);
    run.fragment(7);
    run.draw(1);
    draw(1, 3); // A clean covered row.
    run.draw(9, 6); // Dirty V; the host declines this wider prefix.
    draw(2, 3); // Clean against the V row published by the fallback.
    draw(15, 2); // Out of range, no record, invalidates the anchor.
    draw(3, 3);
    draw(4, 3);
    core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
    draw(0, 3);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(batches.at(-1)).toMatchObject({ supported: 47, kinds: [1, 7, 7, 7, 1, 7, 2, 1] });
    expect(records).toEqual([[8, 1, 3], [24, 0, 6], [8, 2, 3], [8, 4, 3]]);
    expect(events).toEqual(['draw', 'repeat 1', 'repeat 0', 'draw', 'repeat 2', 'draw', 'repeat 4', 'clear', 'draw']);
    expect(draws.map(op => [op.first, op.count, op.vertexCount, firstFloat(op.vertexUniforms), firstFloat(op.fragmentUniforms)]))
      .toEqual([[0, 3, 3, 1, 7], [0, 6, 6, 9, 7], [3, 3, 6, 9, 7], [0, 3, 3, 9, 7]]);
    expect(repeat.mock.calls[2]![0]).toBe(draws[1]);
    expect(repeat.mock.calls[2]![3]).toBeUndefined();
  } finally { core.dispose(); }
});

it('rejects a corrupt kind-7 range before issuing it', ({ skip }) => {
  if (!rangeCapable()) skip();
  const { state } = observeBatchDraws(() => setup(), { ranges: true,
    rangeRecord(view, at) { view.setUint32(at + 12, 0, true); },
  });
  const { core, draws } = state;
  try {
    const run = makeRunScene(state);
    run.bare();
    core.invoke('drawArrays', [GL.TRIANGLES, 1, 2]);
    expect(() => core.getError()).toThrow('Invalid Rust range repeat');
    expect(draws).toHaveLength(1);
  } finally { core.dispose(); }
});

it('dispatches exact ordinary repeats, re-anchors on decline and cuts on non-draw records and drains', () => {
  const { state, batches } = observeBatchDraws(() => setup());
  const { core, host, draws, events } = state;
  try {
    const run = makeRunScene(state);
    core.invoke('enableVertexArrayObjects', []);
    const repeat = vi.fn<NonNullable<SemanticHost['drawRepeatUniforms']>>((_, v, f, clean, observed) => {
      events.push('repeat');
      expect(observed).toBe(true);
      return firstFloat(v) !== 3 && (clean ? firstFloat(f) === 8 : firstFloat(f) === 9);
    });
    host.drawRepeatUniforms = repeat;
    run.fragment(8);
    run.draw(1); run.draw(2); run.draw(3);
    run.fragment(9);
    run.draw(4);
    core.clear!(GL.COLOR_BUFFER_BIT);
    run.draw(5);
    expect(core.enqueueVertexArrayBind?.(null, accepted => expect(accepted).toBe(true))).toBe(true);
    run.draw(6);
    run.draw(7, 2); // Same geometry but a different range.
    expect(core.getError()).toBe(GL.NO_ERROR);
    run.draw(8, 2); // New reply has no host anchor.
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(batches.at(-2)!.kinds).toEqual([1, 1, 1, 1, 2, 1, 5, 1, 1]);
    expect(events).toEqual(['draw', 'repeat', 'repeat', 'draw', 'repeat', 'clear', 'draw', 'draw', 'draw', 'draw']);
    expect(draws.map(op => firstFloat(op.vertexUniforms))).toEqual([1, 3, 5, 6, 7, 8]);
    expect(repeat.mock.calls.map(([anchor, v, f, clean]) =>
      [firstFloat(anchor.vertexUniforms), firstFloat(v), firstFloat(f), clean]))
      .toEqual([[1, 2, 8, true], [1, 3, 8, true], [3, 4, 9, false]]);
  } finally { core.dispose(); }
});

it('borrows a real Wasm reply and rebases its fragment reference before a nested drain grows memory', () => {
  let memory!: WebAssembly.Memory;
  const finishBorrow = vi.fn();
  const { state: borrowed } = observeBatchDraws(() => setup(1, 1024 * 1024, 4096,
    { alpha: true, depth: true }, undefined, finishBorrow), { memory: value => { memory = value; } });
  const { core, host } = borrowed;
  const rows: number[][] = [];
  try {
    const run = makeRunScene(borrowed);
    finishBorrow.mockClear();
    vi.mocked(host.draw).mockImplementationOnce(op => {
      expect(op.vertexUniforms.buffer).toBe(memory.buffer);
      rows.push([firstFloat(op.vertexUniforms), firstFloat(op.fragmentUniforms)]);
      // Entering the core first converts the paused reply to owned bytes.
      core.getError();
      memory.grow(1);
      run.fragment(9);
      run.draw(3);
      expect(core.getError()).toBe(GL.NO_ERROR);
    }).mockImplementationOnce(op => {
      expect(op.vertexUniforms.buffer).toBe(memory.buffer);
      rows.push([firstFloat(op.vertexUniforms), firstFloat(op.fragmentUniforms)]);
    }).mockImplementationOnce(op => {
      expect(op.vertexUniforms.buffer).not.toBe(memory.buffer);
      rows.push([firstFloat(op.vertexUniforms), firstFloat(op.fragmentUniforms)]);
    });
    run.fragment(8);
    run.draw(1); run.draw(2);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(rows).toEqual([[1, 8], [3, 9], [2, 8]]);
    expect(finishBorrow).toHaveBeenCalledTimes(2);
  } finally { core.dispose(); }
});

it('preserves a borrowed reply when another context selects the shared Wasm instance', () => {
  let memory!: WebAssembly.Memory;
  const prepared = prepareRustDrawingCores(module);
  const prototype = WebAssembly.Instance.prototype;
  const getExports = Object.getOwnPropertyDescriptor(prototype, 'exports')!.get!;
  const spy = vi.spyOn(prototype, 'exports', 'get').mockImplementationOnce(function (this: WebAssembly.Instance) {
    const raw: WebAssembly.Exports = getExports.call(this);
    memory = raw.memory as WebAssembly.Memory;
    return raw;
  });
  const state = setup(1, 1024 * 1024, 4096, { alpha: true, depth: true }, prepared, () => {});
  spy.mockRestore();
  const other = setup(2, 1024 * 1024, 4096, { alpha: true, depth: true }, prepared);
  const { core, host } = state;
  try {
    const run = makeRunScene(state);
    const seen: number[] = [];
    vi.mocked(host.draw).mockImplementation(op => {
      if (!seen.length) {
        expect(op.fragmentUniforms.buffer).toBe(memory.buffer);
        // A capability query jumps straight to an ABI export without draining.
        other.core.invoke('supportsDebugShaders', []);
        memory.grow(1);
      }
      expect(op.fragmentUniforms.buffer).not.toBe(memory.buffer);
      seen.push(firstFloat(op.vertexUniforms), firstFloat(op.fragmentUniforms));
    });
    run.fragment(8);
    run.draw(1); run.fragment(9); run.draw(2);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(seen).toEqual([1, 8, 2, 9]);
  } finally {
    core.dispose();
    other.core.dispose();
  }
});

it('keeps the latest accepted exact-repeat uniforms when a following range hook declines', ({ skip }) => {
  if (!rangeCapable()) skip();
  const { state, batches } = observeBatchDraws(() => setup(), { ranges: true });
  const { core, host, draws } = state;
  try {
    const run = makeRunScene(state);
    core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(8 * 16), GL.STATIC_DRAW);
    host.drawRepeatUniforms = vi.fn(() => true);
    host.drawRangeRepeat = vi.fn(() => false);
    run.fragment(8);
    run.draw(1);
    run.fragment(9);
    run.draw(2);
    core.drawArrays!(GL.TRIANGLES, 1, 3);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(batches.at(-1)!.kinds).toEqual([1, 1, 7]);
    expect(host.drawRepeatUniforms).toHaveBeenCalledOnce();
    expect(host.drawRangeRepeat).toHaveBeenCalledExactlyOnceWith(draws[0], 1, 3, undefined);
    expect(draws.map(op => [op.first, firstFloat(op.vertexUniforms), firstFloat(op.fragmentUniforms)]))
      .toEqual([[0, 1, 8], [1, 2, 9]]);
  } finally { core.dispose(); }
});
