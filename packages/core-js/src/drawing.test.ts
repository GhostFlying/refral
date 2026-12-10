import { checkSrgbTextureState } from '../../../tests/core/srgb-textures';
import { checkFloatTextureStorage } from '../../../tests/core/float-textures';
import { checkVertexArrayOwnership } from '../../../tests/core/vertex-arrays';
import { checkMatrixColumnDraws, checkPrimitiveDraws } from "../../../tests/core/primitive-draw-contract";
import { describe, expect, it, vi } from "vitest";
import { allocateContextId, GL, ExecutionResources } from "@refral/core-api";
import type {
  BufferHandle, Compiler, ContextAttributes, DrawingCore, LinkedProgram, ProgramHandle, SemanticHost, ShaderHandle, UniformLocationHandle,
} from "@refral/core-api";
import { createCompilerRegistry } from "@refral/compiler";
import { createJsDrawingCore } from "./drawing.js";

function createContext(attributes: LinkedProgram['attributes'] = [
  { name: 'a_position', type: GL.FLOAT_VEC2, size: 1, location: 0 },
], uniformLayout: Pick<LinkedProgram, 'uniforms' | 'vertexUniformBufferSize' | 'fragmentUniformBufferSize'> = {
  uniforms: [{ name: "u_color", type: GL.FLOAT_VEC4, size: 1, vertexOffset: 0, fragmentOffset: 0,
    arrayStride: 0, matrixStride: 0 }],
  vertexUniformBufferSize: 16, fragmentUniformBufferSize: 16,
}, samplers: LinkedProgram["samplers"] = [],
  attributesOverride: ContextAttributes = {}) {
  const host = {
    limits: { maxTextureDimension2D: 4096, maxBufferSize: 4096 },
    draw: vi.fn<SemanticHost["draw"]>(), clear: vi.fn<SemanticHost["clear"]>(),
    flush: vi.fn<SemanticHost["flush"]>(), finish: vi.fn<SemanticHost["finish"]>(), replaceStorage: vi.fn<SemanticHost["replaceStorage"]>(),
    retireStorage: vi.fn<SemanticHost["retireStorage"]>(), retireDepth: vi.fn<SemanticHost["retireDepth"]>(),
  } satisfies SemanticHost;
  let nextExecutable = 1;
  const compiler: Compiler = {
    compile(source, stage) {
      return {
        source, stage, version: 1, success: !source.includes("compile-failure"), log: "",
        wgsl: "", attributes: [], uniforms: [], varyings: [], outputs: [], uniformBufferSize: 16,
      };
    },
    link(vertex, fragment) {
      return {
        success: vertex.success && fragment.success, log: "",
        vertexWGSL: `vertex-${nextExecutable++}`, fragmentWGSL: "fragment",
        vertexEntryPoint: "main", fragmentEntryPoint: "main",
        attributes, ...uniformLayout, samplers, driverUniformBufferSize: 32,
      };
    },
  };
  const registry = createCompilerRegistry(compiler);
  const release = vi.spyOn(registry, "release");
  const dispose = vi.spyOn(registry, "dispose");
  const contextId = allocateContextId();
  const resources = new ExecutionResources(contextId, host);
  const surface = { width: 64, height: 32 };
  const core = createJsDrawingCore({
    contextId, maxBufferBytes: 4096,
    surface, attributes: { alpha: true, depth: true, ...attributesOverride },
    profile: { vertexAttributes: 4, vertexUniformVectors: 128, fragmentUniformVectors: 64,
      varyingVectors: 8, vertexTextureUnits: 4, fragmentTextureUnits: 4, combinedTextureUnits: 4 },
  }, { host, compiler: registry, resources });
  return { core, host, registry, release, dispose, resources, surface };
}

function createLinkedProgram(core: DrawingCore) {
  const vertex = core.invoke("createShader", [GL.VERTEX_SHADER]) as ShaderHandle;
  const fragment = core.invoke("createShader", [GL.FRAGMENT_SHADER]) as ShaderHandle;
  core.invoke("shaderSource", [vertex, "vertex"]);
  core.invoke("shaderSource", [fragment, "fragment"]);
  core.invoke("compileShader", [vertex]);
  core.invoke("compileShader", [fragment]);
  const program = core.invoke("createProgram", []) as ProgramHandle;
  core.invoke("attachShader", [program, vertex]);
  core.invoke("attachShader", [program, fragment]);
  core.invoke("linkProgram", [program]);
  return { program, vertex, fragment };
}

describe("JS DrawingCore logical boundary", () => {
  it("consumes two-argument uniform calls without modifying frozen caller arguments", () => {
    const { core } = createContext();
    try {
      const { program } = createLinkedProgram(core);
      core.invoke("useProgram", [program]);
      const location = core.invoke("getUniformLocation", [program, "u_color"]);
      const input = new Float32Array([1, 2, 3, 4]);
      const args = [location, input];
      Object.freeze(args);
      core.invoke("uniform4fv", args);
      input.fill(0);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(core.invoke("getUniform", [program, location])).toEqual(new Float32Array([1, 2, 3, 4]));
    } finally { core.dispose(); }
  });

  it("uses one empty inactive fragment snapshot without aliasing active vertex values", () => {
    const { core, host } = createContext([], {
      uniforms: [{ name: "u_value", type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: null,
        arrayStride: 0, matrixStride: 0 }],
      vertexUniformBufferSize: 16, fragmentUniformBufferSize: 0,
    });
    try {
      const { program } = createLinkedProgram(core);
      core.invoke("useProgram", [program]);
      const location = core.invoke("getUniformLocation", [program, "u_value"]);
      const element = core.createBuffer()!;
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, element);
      core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2]), GL.STATIC_DRAW);
      core.invoke("uniform1f", [location, 0.25]);
      core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
      core.invoke("uniform1f", [location, 0.75]);
      core.invoke("drawElements", [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, 0]);
      const [first, second] = host.draw.mock.calls.map(([draw]) => draw);
      expect(first!.fragmentUniforms.byteLength).toBe(0);
      expect(second!.fragmentUniforms).toBe(first!.fragmentUniforms);
      expect(Object.isFrozen(first!.fragmentUniforms)).toBe(true);
      for (const [draw, expected] of [[first!, 0.25], [second!, 0.75]] as const) {
        expect(new DataView(draw.vertexUniforms.buffer, draw.vertexUniforms.byteOffset).getFloat32(0, true)).toBe(expected);
      }
      core.invoke("drawElements", [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, -1]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(core.markLost()).toBe(true);
      expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
      core.invoke("drawArrays", [-1, 0, 3]);
      core.invoke("drawElements", [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, -1]);
      core.invoke("uniform1f", [location, 1]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(host.draw).toHaveBeenCalledTimes(2);
    } finally { core.dispose(); }
  });

  it("versions queued vertex and index bytes only after successful buffer writes", () => {
    const { core, host } = createContext();
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const vertex = core.createBuffer()!;
    core.bindBuffer(GL.ARRAY_BUFFER, vertex);
    core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24).fill(1), GL.STATIC_DRAW);
    core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 0, 0]);
    core.invoke("enableVertexAttribArray", [0]);
    const index = core.createBuffer()!;
    core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, index);
    core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2]), GL.STATIC_DRAW);
    const draw = () => {
      core.invoke("drawElements", [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, 0]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      return host.draw.mock.lastCall![0];
    };
    const earlier = draw();
    core.bufferData(GL.ARRAY_BUFFER, -1, GL.STATIC_DRAW);
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    core.bufferSubData(GL.ELEMENT_ARRAY_BUFFER, 3, new Uint8Array([2]));
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    core.bufferSubData(GL.ELEMENT_ARRAY_BUFFER, 3, new Uint8Array());
    const unchanged = draw();
    expect(unchanged.attributes).toBe(earlier.attributes);
    expect(unchanged.indices).toBe(earlier.indices);
    expect(unchanged.attributes[0]!.bufferVersion).toBe(earlier.attributes[0]!.bufferVersion);
    expect(unchanged.indices!.bufferVersion).toBe(earlier.indices!.bufferVersion);

    core.bufferSubData(GL.ARRAY_BUFFER, 0, new Uint8Array([7]));
    core.bufferSubData(GL.ELEMENT_ARRAY_BUFFER, 2, new Uint8Array([1]));
    const updated = draw();
    expect(updated.attributes[0]!.bufferVersion).toMatch(/:1:2$/);
    expect(updated.indices!.bufferVersion).toMatch(/:1:2$/);
    expect(updated.indices).not.toBe(earlier.indices);
    expect(updated.vertexCount).toBe(2);

    core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24).fill(8), GL.STATIC_DRAW);
    core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([2, 1, 0]), GL.STATIC_DRAW);
    const reallocated = draw();
    expect(reallocated.attributes[0]!.bufferVersion).toMatch(/:2:3$/);
    expect(reallocated.indices!.bufferVersion).toMatch(/:2:3$/);
    expect(reallocated.vertexCount).toBe(3);
    expect([earlier, updated, reallocated].map(draw => draw.attributes[0]!.data![0])).toEqual([1, 7, 8]);
    expect([earlier, updated, reallocated].map(draw => [...draw.indices!.data])).toEqual([[0, 1, 2], [0, 1, 1], [2, 1, 0]]);
  });

  it("forwards all scalar uniform components in order", () => {
    const { core } = createContext();
    try {
      const { program } = createLinkedProgram(core);
      core.invoke("useProgram", [program]);
      const location = core.invoke("getUniformLocation", [program, "u_color"]);
      core.invoke("uniform4f", [location, 1, 2, 3, 4]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(core.invoke("getUniform", [program, location])).toEqual(new Float32Array([1, 2, 3, 4]));
    } finally { core.dispose(); }
  });

  it("forwards matrix values and preserves transpose validation", () => {
    const { core } = createContext(undefined, {
      uniforms: [{ name: "u_matrix", type: GL.FLOAT_MAT4, size: 1, vertexOffset: 0, fragmentOffset: null,
        arrayStride: 0, matrixStride: 16 }],
      vertexUniformBufferSize: 64, fragmentUniformBufferSize: 0,
    });
    try {
      const { program } = createLinkedProgram(core);
      core.invoke("useProgram", [program]);
      const location = core.invoke("getUniformLocation", [program, "u_matrix"]);
      const input = Float32Array.from({ length: 16 }, (_, i) => i + 1);
      core.invoke("uniformMatrix4fv", [location, false, input]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      expect(core.invoke("getUniform", [program, location])).toEqual(input);
      core.invoke("uniformMatrix4fv", [location, true, new Float32Array(16)]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      expect(core.invoke("getUniform", [program, location])).toEqual(input);
    } finally { core.dispose(); }
  });

  it("ignores null locations and rejects foreign ones before setter validation", () => {
    const { core } = createContext();
    const { core: foreign } = createContext();
    try {
      const { program } = createLinkedProgram(core);
      const { program: foreignProgram } = createLinkedProgram(foreign);
      const foreignLocation = foreign.invoke("getUniformLocation", [foreignProgram, "u_color"]);
      expect(foreignLocation).not.toBeNull();
      core.invoke("useProgram", [program]);
      const invalidInput = new Float32Array(0);
      core.invoke("uniformMatrix4fv", [null, true, invalidInput]);
      core.invoke("uniform4fv", [null, invalidInput]);
      expect(core.getError()).toBe(GL.NO_ERROR);
      core.invoke("uniformMatrix4fv", [foreignLocation, true, invalidInput]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      core.invoke("uniform4fv", [foreignLocation, invalidInput]);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
      expect(core.invoke("getUniform", [program, core.invoke("getUniformLocation", [program, "u_color"])]))
        .toEqual(new Float32Array(4));
    } finally {
      core.dispose();
      foreign.dispose();
    }
  });

  it('shares raster snapshots across draws and clears only until a successful raster write', () => {
    const { core, host } = createContext([]);
    try {
      core.invoke('useProgram', [createLinkedProgram(core).program]);
      const draw = () => {
        core.invoke('drawArrays', [GL.TRIANGLES, 0, 3]);
        return host.draw.mock.calls.at(-1)![0].state;
      };
      const first = draw();
      const original = structuredClone(first);
      core.invoke('viewport', [0, 0, -1, 32]);
      expect(core.getError()).toBe(GL.INVALID_VALUE);
      core.invoke('clearColor', [1, 0, 0, 1]);
      core.invoke('clear', [GL.COLOR_BUFFER_BIT]);
      expect(host.clear.mock.calls[0]![1]).toBe(first);
      expect(draw()).toBe(first);
      core.invoke('stencilMaskSeparate', [GL.BACK, 0x52]);
      const second = draw();
      expect(second).not.toBe(first);
      expect(second.stencilBack.writeMask).toBe(0x52);
      core.invoke('viewport', [1, 2, 3, 4]);
      const third = draw();
      expect(third.viewport).toEqual([1, 2, 3, 4]);
      expect(second.viewport).toEqual(original.viewport);
      expect(draw()).toBe(third);
      expect(first).toEqual(original);
      expect(core.getError()).toBe(GL.NO_ERROR);
    } finally { core.dispose(); }
  });

  it('gates sRGB encodings and preserves upload and attachment state', () => {
    const { core, resources } = createContext();
    try { checkSrgbTextureState(core, resources); } finally { core.dispose(); }
  });

  it('retains full-precision float texture updates through the resource transport', () => {
    const { core, resources } = createContext();
    try { checkFloatTextureStorage(core, resources); } finally { core.dispose(); }
  });

  it('retains buffer storage for an unbound vertex array and rejects stale names', () => {
    checkVertexArrayOwnership(createContext().core);
  });

  it("validates every matrix column and snapshots its generic attribute state", () => {
    const { core, host } = createContext([{ name: "matrix", type: GL.FLOAT_MAT3, size: 1, location: 1 }]);
    try {
      core.invoke("useProgram", [createLinkedProgram(core).program]);
      checkMatrixColumnDraws(core, () => host.draw.mock.calls.map(([draw]) => draw));
    } finally { core.dispose(); }
  });
  it("plans line and fan draws with WebGL1 culling and index validation", () => {
    const { core, host } = createContext();
    try {
      core.invoke("useProgram", [createLinkedProgram(core).program]);
      checkPrimitiveDraws(core, () => host.draw.mock.calls.map(([draw]) => draw));
    } finally {
      core.dispose();
    }
  });
  it.each([1, 2, 3, 4])("rejects short vertexAttrib%dfv inputs without changing the current value", (components) => {
    const { core } = createContext();
    core.invoke("vertexAttrib4f", [0, 0.25, 0.5, 0.75, 1]);
    core.invoke(`vertexAttrib${components}fv`, [0, new Float32Array(components - 1)]);
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    expect(core.invoke("getVertexAttrib", [0, GL.CURRENT_VERTEX_ATTRIB])).toEqual(new Float32Array([0.25, 0.5, 0.75, 1]));
    core.invoke(`vertexAttrib${components}fv`, [0, new Float32Array([1, 2, 3, 4, 5])]);
    expect(core.invoke("getVertexAttrib", [0, GL.CURRENT_VERTEX_ATTRIB])).toEqual(new Float32Array([
      1, components > 1 ? 2 : 0, components > 2 ? 3 : 0, components > 3 ? 4 : 1,
    ]));
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("allows a null ARRAY_BUFFER pointer at offset zero and preserves state after rejecting a nonzero offset", () => {
    const { core } = createContext();
    const buffer = core.createBuffer()!;
    core.bindBuffer(GL.ARRAY_BUFFER, buffer);
    core.bufferData(GL.ARRAY_BUFFER, 64, GL.STATIC_DRAW);
    core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 8, 8]);
    core.bindBuffer(GL.ARRAY_BUFFER, null);
    core.invoke("vertexAttribPointer", [0, 3, GL.FLOAT, true, 16, 4]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.invoke("getVertexAttrib", [0, GL.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING])).toBe(buffer);
    expect(core.invoke("getVertexAttribOffset", [0, GL.VERTEX_ATTRIB_ARRAY_POINTER])).toBe(8);
    core.invoke("vertexAttribPointer", [0, 3, GL.FLOAT, true, 16, 0]);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(core.invoke("getVertexAttrib", [0, GL.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING])).toBeNull();
    expect(core.invoke("getVertexAttrib", [0, GL.VERTEX_ATTRIB_ARRAY_SIZE])).toBe(3);
    expect(core.invoke("getVertexAttrib", [0, GL.VERTEX_ATTRIB_ARRAY_NORMALIZED])).toBe(true);
    expect(core.invoke("getVertexAttrib", [0, GL.VERTEX_ATTRIB_ARRAY_STRIDE])).toBe(16);
    expect(core.invoke("getVertexAttribOffset", [0, GL.VERTEX_ATTRIB_ARRAY_POINTER])).toBe(0);
  });

  it("returns typed handles for object results while sharing Buffer and draw state", () => {
    const { core, host } = createContext();
    const { program, vertex, fragment } = createLinkedProgram(core);
    expect(program).toMatchObject({ kind: "program", contextId: core.contextId });
    expect(vertex).toMatchObject({ kind: "shader", contextId: core.contextId });
    expect(Object.isFrozen(program)).toBe(true);
    expect(core.invoke("getAttachedShaders", [program])).toEqual([vertex, fragment]);
    core.invoke("useProgram", [program]);
    expect(core.invoke("getParameter", [GL.CURRENT_PROGRAM])).toBe(program);
    const buffer = core.invoke("createBuffer", []) as BufferHandle;
    core.invoke("bindBuffer", [GL.ARRAY_BUFFER, buffer]);
    const source = new Float32Array([-1, -1, 1, -1, 0, 1]);
    core.invoke("bufferData", [GL.ARRAY_BUFFER, new Uint8Array(source.buffer), GL.DYNAMIC_DRAW]);
    core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 0, 0]);
    core.invoke("enableVertexAttribArray", [0]);
    expect(core.invoke("getParameter", [GL.ARRAY_BUFFER_BINDING])).toBe(buffer);
    expect(core.invoke("getVertexAttrib", [0, GL.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING])).toBe(buffer);
    const location = core.invoke("getUniformLocation", [program, "u_color"]) as UniformLocationHandle;
    expect(location).toMatchObject({ kind: "uniform-location", contextId: core.contextId });
    core.invoke("uniform4f", [location, 1, 0, 0, 1]);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    const earlier = host.draw.mock.calls[0]![0];
    core.bufferSubData(GL.ARRAY_BUFFER, 0, new Uint8Array(new Float32Array([0, 0]).buffer));
    core.invoke("uniform4f", [location, 0, 1, 0, 1]);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    const bytes = earlier.vertexUniforms;
    expect(Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4))).toEqual([1, 0, 0, 1]);
    expect(Array.from(new Float32Array(earlier.attributes[0]!.data!.buffer))).toEqual([-1, -1, 1, -1, 0, 1]);
    expect(core.invoke("getUniform", [program, location])).toEqual(new Float32Array([0, 1, 0, 1]));
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("rejects foreign, wrong-kind, and malformed handles without aliasing another object", () => {
    const { core } = createContext();
    const { program, vertex } = createLinkedProgram(core);
    const foreign = createLinkedProgram(createContext().core).program;
    core.invoke("useProgram", [program]);
    core.invoke("useProgram", [foreign]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("shaderSource", [program, "wrong kind"]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("useProgram", [{ ...program, generation: program.generation + 1 }]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.invoke("getParameter", [GL.CURRENT_PROGRAM])).toBe(program);
    expect(core.invoke("isShader", [program])).toBe(false);
    expect(core.invoke("isProgram", [vertex])).toBe(false);
    expect(core.invoke("isProgram", [foreign])).toBe(false);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("retires locations on relink and preserves failed-current-program validation", () => {
    const { core, host } = createContext();
    const { program, vertex } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const old = core.invoke("getUniformLocation", [program, "u_color"]) as UniformLocationHandle;
    core.invoke("uniform4f", [old, 1, 0, 0, 1]);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    core.invoke("linkProgram", [program]);
    const fresh = core.invoke("getUniformLocation", [program, "u_color"]) as UniformLocationHandle;
    expect(fresh.slot).toBe(old.slot);
    expect(fresh.generation).toBe(old.generation + 1);
    expect(core.invoke("getUniform", [program, fresh])).toEqual(new Float32Array(4));
    core.invoke("uniform4f", [old, 1, 1, 1, 1]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("shaderSource", [vertex, "compile-failure"]);
    core.invoke("compileShader", [vertex]);
    core.invoke("linkProgram", [program]);
    core.invoke("uniform4f", [fresh, 1, 1, 1, 1]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(host.draw).toHaveBeenCalledTimes(1);
    core.invoke("uniformMatrix4fv", [null, true, new Float32Array(0)]);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("keeps deleted attached shaders live until detach and makes old deletion harmless after slot reuse", () => {
    const { core } = createContext();
    const { program, vertex } = createLinkedProgram(core);
    core.invoke("deleteShader", [vertex]);
    expect(core.invoke("isShader", [vertex])).toBe(true);
    expect(core.invoke("getAttachedShaders", [program])).toContain(vertex);
    core.invoke("detachShader", [program, vertex]);
    expect(core.invoke("isShader", [vertex])).toBe(false);
    const replacement = core.invoke("createProgram", []) as ProgramHandle;
    expect(replacement.slot).toBe(vertex.slot);
    expect(replacement.generation).toBe(vertex.generation + 1);
    core.invoke("deleteShader", [vertex]);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(core.invoke("isProgram", [replacement])).toBe(true);
    core.invoke("shaderSource", [vertex, "stale"]);
    expect(core.getError()).toBe(GL.INVALID_VALUE);
  });

  it("allows source, compilation, and attachment commands while a deleted shader remains retained", () => {
    const { core } = createContext();
    const { program, vertex } = createLinkedProgram(core);
    const peer = core.invoke("createProgram", []) as ProgramHandle;
    core.invoke("deleteShader", [vertex]);
    expect(core.invoke("getShaderParameter", [vertex, GL.DELETE_STATUS])).toBe(true);
    core.invoke("shaderSource", [vertex, "recompiled retained shader"]);
    expect(core.invoke("getShaderSource", [vertex])).toBe("recompiled retained shader");
    core.invoke("compileShader", [vertex]);
    expect(core.invoke("getShaderParameter", [vertex, GL.COMPILE_STATUS])).toBe(true);
    core.invoke("attachShader", [peer, vertex]);
    expect(core.invoke("getAttachedShaders", [peer])).toEqual([vertex]);
    core.invoke("detachShader", [program, vertex]);
    expect(core.invoke("isShader", [vertex])).toBe(true);
    core.invoke("detachShader", [peer, vertex]);
    expect(core.invoke("isShader", [vertex])).toBe(false);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(core.invoke("getShaderParameter", [vertex, GL.DELETE_STATUS])).toBeNull();
    expect(core.getError()).toBe(GL.INVALID_VALUE);
  });

  it("allows current deleted program queries and relinking while rejecting a new useProgram call", () => {
    const { core, host } = createContext();
    const { program, vertex } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const old = core.invoke("getUniformLocation", [program, "u_color"]);
    core.invoke("deleteProgram", [program]);
    core.invoke("useProgram", [program]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.invoke("getUniform", [program, old])).toEqual(new Float32Array(4));
    expect(core.invoke("getAttribLocation", [program, "a_position"])).toBe(0);
    expect(core.invoke("getUniformLocation", [program, "u_color"])).not.toBeNull();
    core.invoke("bindAttribLocation", [program, 0, "a_position"]);
    core.invoke("detachShader", [program, vertex]);
    core.invoke("attachShader", [program, vertex]);
    core.invoke("linkProgram", [program]);
    expect(core.invoke("getProgramParameter", [program, GL.LINK_STATUS])).toBe(true);
    expect(core.invoke("getProgramParameter", [program, GL.DELETE_STATUS])).toBe(true);
    const fresh = core.invoke("getUniformLocation", [program, "u_color"]);
    core.invoke("uniform4f", [fresh, 0, 1, 0, 1]);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    expect(host.draw).toHaveBeenCalledTimes(1);
    expect(core.invoke("getParameter", [GL.CURRENT_PROGRAM])).toBe(program);
    expect(core.getError()).toBe(GL.NO_ERROR);
    core.invoke("uniform4f", [old, 1, 1, 1, 1]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("useProgram", [null]);
    expect(core.invoke("isProgram", [program])).toBe(false);
    expect(core.invoke("getProgramParameter", [program, GL.DELETE_STATUS])).toBeNull();
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    expect(core.invoke("getUniformLocation", [program, "u_color"])).toBeNull();
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    core.invoke("useProgram", [program]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("deleteProgram", [program]);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("releases artifacts on replacement and final retention release while keeping queued draw data", () => {
    const { core, host, release, dispose } = createContext();
    const { program, vertex, fragment } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    const earlier = host.draw.mock.calls[0]![0];
    core.invoke("shaderSource", [vertex, "replacement"]);
    core.invoke("compileShader", [vertex]);
    core.invoke("linkProgram", [program]);
    core.invoke("shaderSource", [vertex, "compile-failure"]);
    core.invoke("compileShader", [vertex]);
    core.invoke("linkProgram", [program]);
    expect(release.mock.calls.flatMap(([ids]) => ids)).toEqual([1, 3, 4, 7]);
    core.invoke("deleteShader", [vertex]);
    core.invoke("deleteShader", [fragment]);
    core.invoke("deleteProgram", [program]);
    expect(core.invoke("isProgram", [program])).toBe(true);
    expect(release.mock.calls.flatMap(([ids]) => ids)).toEqual([1, 3, 4, 7]);
    core.invoke("useProgram", [null]);
    expect(core.invoke("isProgram", [program])).toBe(false);
    expect(core.invoke("isShader", [vertex])).toBe(false);
    expect(release.mock.calls.flatMap(([ids]) => ids)).toEqual([1, 3, 4, 7, 5, 6, 2]);
    expect(earlier.program.vertexWGSL).toBe("vertex-1");
    expect(earlier.program.uniforms[0]!.name).toBe("u_color");
    core.dispose();
    core.dispose();
    const released = release.mock.calls.flatMap(([ids]) => ids);
    expect(new Set(released).size).toBe(7);
    expect(released).toHaveLength(7);
    expect(dispose).not.toHaveBeenCalled();
  });

  it("preserves deleted-current drawing until unbinding and releases all remaining resources on disposal", () => {
    const { core, host, release } = createContext();
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const location = core.invoke("getUniformLocation", [program, "u_color"]);
    core.invoke("deleteProgram", [program]);
    core.invoke("uniform4f", [location, 0, 0, 1, 1]);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    expect(host.draw).toHaveBeenCalledTimes(1);
    expect(core.invoke("getParameter", [GL.CURRENT_PROGRAM])).toBe(program);
    expect(core.getError()).toBe(GL.NO_ERROR);
    core.dispose();
    expect(release.mock.calls.flatMap(([ids]) => ids).sort()).toEqual([1, 2, 3]);
    expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(core.invoke("createShader", [GL.VERTEX_SHADER])).toBeNull();
    expect(core.invoke("createProgram", [])).toBeNull();
    expect(core.createBuffer()).toBeNull();
    expect(core.invoke("drawingBufferWidth", [])).toBe(0);
    core.invoke("compileShader", [program]);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("preserves source code units and existing JS texture/framebuffer operations", () => {
    const { core } = createContext();
    const shader = core.invoke("createShader", [GL.VERTEX_SHADER]);
    const source = "// \ud800\0 shader\n";
    core.invoke("shaderSource", [shader, source]);
    expect(core.invoke("getShaderSource", [shader])).toBe(source);
    const texture = core.invoke("createTexture", []);
    const framebuffer = core.invoke("createFramebuffer", []);
    core.invoke("bindTexture", [GL.TEXTURE_2D, texture]);
    core.invoke("texImage2D", [GL.TEXTURE_2D, 0, GL.RGBA, 2, 2, 0, GL.RGBA, GL.UNSIGNED_BYTE, null]);
    core.invoke("bindFramebuffer", [GL.FRAMEBUFFER, framebuffer]);
    core.invoke("framebufferTexture2D", [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, texture, 0]);
    expect(core.invoke("checkFramebufferStatus", [GL.FRAMEBUFFER])).toBe(GL.FRAMEBUFFER_COMPLETE);
    expect(core.captureTarget()).toMatchObject({ width: 2, height: 2, isDefault: false });
    core.invoke("clear", [GL.COLOR_BUFFER_BIT]);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });
});

function repeatFixture(samplers: LinkedProgram["samplers"] = []) {
  const fixture = createContext(undefined, undefined, samplers, { stencil: true });
  const { core, host } = fixture;
  const linked = createLinkedProgram(core);
  core.invoke("useProgram", [linked.program]);
  const vertex = core.createBuffer()!;
  const element = core.createBuffer()!;
  core.bindBuffer(GL.ARRAY_BUFFER, vertex);
  core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(24).fill(1), GL.STATIC_DRAW);
  core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 0, 0]);
  core.invoke("enableVertexAttribArray", [0]);
  core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, element);
  core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2, 8, 0, 0]), GL.STATIC_DRAW);
  // Observe proof identity independently of the pre-existing descriptor caches.
  const internal = (core as unknown as { context: {
    lastDrawProof?: object;
    geometryRevision: number;
    textureStateRevision: number;
  } }).context;
  const draw = (indexed: boolean, firstOrOffset = 0, count = 3,
    mode: number = GL.TRIANGLES, type: number = GL.UNSIGNED_BYTE) => {
    if (indexed) core.drawElements!(mode, count, type, firstOrOffset);
    else core.drawArrays!(mode, firstOrOffset, count);
  };
  const last = () => host.draw.mock.lastCall![0];
  return { ...fixture, ...linked, internal, draw, last, vertex, element };
}

describe.each([false, true])("successful draw proof (indexed %s)", indexed => {
  const scenarios: [string, (f: ReturnType<typeof repeatFixture>) => void,
    number, number, "rearmed" | "same" | "empty"][] = [
    ["inactive enabled missing buffer", ({ core, draw }) => {
      core.invoke("enableVertexAttribArray", [3]); draw(indexed);
    }, GL.INVALID_OPERATION, 0, "empty"],
    ["changed first or index offset", ({ draw }) => draw(indexed, 1), GL.INVALID_OPERATION, 0, "empty"],
    ["changed index type", ({ draw }) => draw(indexed, 0, 3, GL.TRIANGLES, GL.UNSIGNED_INT),
      indexed ? GL.INVALID_ENUM : GL.NO_ERROR, indexed ? 0 : 1, indexed ? "empty" : "same"],
    ["shorter storage", ({ core, draw }) => {
      core.bufferData(indexed ? GL.ELEMENT_ARRAY_BUFFER : GL.ARRAY_BUFFER, 2, GL.STATIC_DRAW);
      draw(indexed);
    }, GL.INVALID_OPERATION, 0, "empty"],
    ["new buffer contents", ({ core, draw }) => {
      core.bufferSubData(indexed ? GL.ELEMENT_ARRAY_BUFFER : GL.ARRAY_BUFFER, 0,
        new Uint8Array([indexed ? 1 : 7]));
      draw(indexed);
    }, GL.NO_ERROR, 1, "rearmed"],
    ["index maximum after sub-data", ({ core, draw }) => {
      core.bufferSubData(GL.ELEMENT_ARRAY_BUFFER, 1, new Uint8Array([9]));
      if (!indexed) core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 0, 8]);
      draw(indexed);
    }, GL.INVALID_OPERATION, 0, "empty"],
    ["different VAO", ({ core, draw, element }) => {
      core.invoke("bindVertexArrayOES", [core.invoke("createVertexArrayOES", [])]);
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, element); draw(indexed);
    }, GL.NO_ERROR, 1, "rearmed"],
    ["different element buffer", ({ core, draw }) => {
      core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, core.createBuffer());
      core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 9, 2]), GL.STATIC_DRAW);
      draw(indexed);
    }, indexed ? GL.INVALID_OPERATION : GL.NO_ERROR, indexed ? 0 : 1, indexed ? "empty" : "rearmed"],
    ["changed index extension", ({ core, draw }) => {
      core.invoke("enableElementIndexUint", []); draw(indexed);
    }, GL.NO_ERROR, 1, "rearmed"],
    ["stale location after relink", ({ core, program, draw }) => {
      const old = core.invoke("getUniformLocation", [program, "u_color"]);
      core.invoke("linkProgram", [program]);
      core.invoke("uniform4f", [old, 0, 0, 0, 0]);
      draw(indexed);
    }, GL.INVALID_OPERATION, 1, "rearmed"],
    ["failed relink", ({ core, program, fragment, draw }) => {
      core.invoke("shaderSource", [fragment, "compile-failure"]);
      core.invoke("compileShader", [fragment]);
      core.invoke("linkProgram", [program]); draw(indexed);
    }, GL.INVALID_OPERATION, 0, "empty"],
    ["stencil mismatch", ({ core, draw }) => {
      core.invoke("enable", [GL.STENCIL_TEST]);
      core.invoke("stencilMaskSeparate", [GL.BACK, 0x52]); draw(indexed);
    }, GL.INVALID_OPERATION, 0, "empty"],
    ["non-default incomplete target", ({ core, draw }) => {
      core.invoke("bindFramebuffer", [GL.FRAMEBUFFER, core.invoke("createFramebuffer", [])]); draw(indexed);
    }, GL.INVALID_FRAMEBUFFER_OPERATION, 0, "empty"],
    ["zero count", ({ draw }) => draw(indexed, 0, 0), GL.NO_ERROR, 0, "empty"],
    ["negative count", ({ draw }) => draw(indexed, 0, -1), GL.INVALID_VALUE, 0, "empty"],
    ["NaN count", ({ draw }) => draw(indexed, 0, NaN), GL.INVALID_VALUE, 0, "empty"],
    ["non-integer first/offset", ({ draw }) => draw(indexed, 0.5),
      indexed ? GL.INVALID_OPERATION : GL.INVALID_VALUE, 0, "empty"],
    ["non-triangle topology", ({ draw }) => draw(indexed, 0, 3, GL.LINES), GL.NO_ERROR, 1, "empty"],
    ["cull no-op", ({ core, draw }) => {
      core.invoke("enable", [GL.CULL_FACE]); core.invoke("cullFace", [GL.FRONT_AND_BACK]); draw(indexed);
    }, GL.NO_ERROR, 0, "empty"],
    ["empty target", ({ surface, draw }) => { surface.width = 0; draw(indexed); }, GL.NO_ERROR, 0, "empty"],
    ["host-clipped viewport", ({ core, draw }) => {
      core.invoke("viewport", [64, 0, 4, 4]); draw(indexed);
    }, GL.NO_ERROR, 1, "empty"],
    ["clipped scissor", ({ core, draw }) => {
      core.invoke("enable", [GL.SCISSOR_TEST]); core.invoke("scissor", [0, 0, 0, 32]); draw(indexed);
    }, GL.NO_ERROR, 1, "empty"],
    ["context loss", ({ core, draw }) => {
      expect(core.markLost()).toBe(true); draw(indexed);
    }, GL.CONTEXT_LOST_WEBGL, 0, "empty"],
    ["saturated geometry revision", ({ internal, draw }) => {
      internal.geometryRevision = Number.MAX_SAFE_INTEGER; draw(indexed);
    }, GL.NO_ERROR, 1, "empty"],
    ["saturated texture revision", ({ internal, draw }) => {
      internal.textureStateRevision = Number.MAX_SAFE_INTEGER; draw(indexed);
    }, GL.NO_ERROR, 1, "empty"],
  ];
  it.each(scenarios)("%s", (_name, change, error, emitted, result) => {
    const f = repeatFixture();
    try {
      f.draw(indexed);
      const first = f.last(), originalProof = f.internal.lastDrawProof;
      expect(originalProof).toBeDefined();
      f.draw(indexed);
      expect(f.internal.lastDrawProof).toBe(originalProof);
      expect(f.last()).not.toBe(first);
      change(f);
      expect(f.core.getError()).toBe(error);
      expect(f.core.getError()).toBe(GL.NO_ERROR);
      expect(f.host.draw).toHaveBeenCalledTimes(2 + emitted);
      if (result === "empty") expect(f.internal.lastDrawProof).toBeUndefined();
      else if (result === "same") expect(f.internal.lastDrawProof).toBe(originalProof);
      else {
        expect(f.internal.lastDrawProof).toBeDefined();
        expect(f.internal.lastDrawProof).not.toBe(originalProof);
      }
      expect(first.attributes[0]!.data![0]).toBe(1);
      expect(first.indices && [...first.indices.data]).toEqual(indexed ? [0, 1, 2, 8, 0, 0] : null);
    } finally { f.core.dispose(); }
  });

  it("checks texture conflicts and default-to-FBO feedback before emitting", () => {
    const f = repeatFixture([
      { name: "image", type: GL.SAMPLER_2D, size: 1, textureBinding: 0, samplerBinding: 1 },
      { name: "cube", type: GL.SAMPLER_CUBE, size: 1, textureBinding: 2, samplerBinding: 3 },
    ]);
    const { core, program, draw, host, internal } = f;
    const cube = core.invoke("getUniformLocation", [program, "cube"]);
    const texture = core.invoke("createTexture", []);
    core.invoke("bindTexture", [GL.TEXTURE_2D, texture]);
    core.invoke("texImage2D", [GL.TEXTURE_2D, 0, GL.RGBA, 1, 1, 0, GL.RGBA, GL.UNSIGNED_BYTE, new Uint8Array(4)]);
    core.invoke("uniform1i", [cube, 1]);
    draw(indexed); draw(indexed);
    expect(internal.lastDrawProof).toBeDefined();
    core.invoke("uniform1i", [cube, 0]);
    draw(indexed);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(internal.lastDrawProof).toBeUndefined();
    core.invoke("uniform1i", [cube, 1]);
    draw(indexed);
    core.invoke("bindFramebuffer", [GL.FRAMEBUFFER, core.invoke("createFramebuffer", [])]);
    core.invoke("framebufferTexture2D", [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, texture, 0]);
    draw(indexed);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(host.draw).toHaveBeenCalledTimes(3);
    expect(internal.lastDrawProof).toBeUndefined();
    core.dispose();
  });

  it("preserves resize observation order and retained uniforms with nested getters and host callbacks", () => {
    const f = repeatFixture();
    const { core, surface, program, draw, host, internal, last } = f;
    const loc = core.invoke("getUniformLocation", [program, "u_color"]);
    const uniform = (n: number) => core.invoke("uniform4f", [loc, n, 0, 0, 0]);
    const values = () => host.draw.mock.calls.map(([row]) => new DataView(
      row.vertexUniforms.buffer, row.vertexUniforms.byteOffset).getFloat32(0, true));
    uniform(1); draw(indexed);
    const before = last();
    uniform(2); draw(indexed);
    expect(last().fragmentUniformUnchanged).toBe(false);
    draw(indexed);
    expect(last().fragmentUniformUnchanged).toBe(true);
    const observations: string[] = [];
    let width = 64, reenter = true;
    Object.defineProperties(surface, {
      width: { get() {
        observations.push("width");
        if (reenter) {
          reenter = false;
          width = 65;
          uniform(3); draw(indexed);
          width = 64;
          uniform(4);
        }
        return width;
      } },
      height: { get() { observations.push("height"); return 32; } },
    });
    draw(indexed);
    expect(observations).toEqual(["width", "width", "height", "height"]);
    expect(internal.lastDrawProof).toBeUndefined();
    expect(last().target).not.toBe(before.target); // Same dimensions, new semantic target identity.
    expect(last().target).toEqual(before.target);
    expect(values()).toEqual([1, 2, 2, 3, 4]);
    expect(new DataView(before.fragmentUniforms.buffer, before.fragmentUniforms.byteOffset).getFloat32(0, true)).toBe(1);

    draw(indexed);
    expect(internal.lastDrawProof).toBeDefined();
    host.draw.mockImplementationOnce(() => {
      core.invoke("enableVertexAttribArray", [3]);
      draw(indexed);
    });
    draw(indexed);
    expect(internal.lastDrawProof).toBeUndefined();
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(host.draw).toHaveBeenCalledTimes(7);
    draw(indexed);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(host.draw).toHaveBeenCalledTimes(7);
    core.dispose();
  });

  it("does not arm from a reentrant sampler mutation or a throwing getter", () => {
    const { core, surface, program, draw, host, internal } = repeatFixture([
      { name: "image", type: GL.SAMPLER_2D, size: 1, textureBinding: 0, samplerBinding: 1 },
      { name: "cube", type: GL.SAMPLER_CUBE, size: 1, textureBinding: 2, samplerBinding: 3 },
    ]);
    const cube = core.invoke("getUniformLocation", [program, "cube"]);
    core.invoke("uniform1i", [cube, 1]);
    draw(indexed);
    const failure = new Error("width getter");
    Object.defineProperty(surface, "width", { configurable: true, get() { throw failure; } });
    expect(() => draw(indexed)).toThrow(failure);
    expect(internal.lastDrawProof).toBeUndefined();
    expect(host.draw).toHaveBeenCalledTimes(1);

    Object.defineProperty(surface, "width", { value: 64, configurable: true });
    draw(indexed);
    expect(internal.lastDrawProof).toBeDefined();
    const width = vi.fn(() => { core.invoke("uniform1i", [cube, 0]); return 64; });
    Object.defineProperty(surface, "width", { get: width });
    draw(indexed);
    expect(host.draw).toHaveBeenCalledTimes(3); // Conflict check preceded the getter.
    expect(internal.lastDrawProof).toBeUndefined();
    expect(core.getError()).toBe(GL.NO_ERROR);
    draw(indexed);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(width).toHaveBeenCalledTimes(1);
    expect(host.draw).toHaveBeenCalledTimes(3);
    core.dispose();
  });

  it("uses exactly one getter pair and the old validation prefix if geometry changes in a getter", () => {
    const { core, surface, draw, host, internal, last } = repeatFixture();
    draw(indexed);
    const first = last();
    let calls = 0;
    Object.defineProperty(surface, "width", { get() {
      if (calls++ === 0) core.invoke("enableVertexAttribArray", [3]);
      return 64;
    } });
    draw(indexed);
    expect(calls).toBe(1);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(last().attributes).toBe(first.attributes);
    expect(internal.lastDrawProof).toBeUndefined();
    draw(indexed);
    expect(calls).toBe(1);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(host.draw).toHaveBeenCalledTimes(2);
    core.dispose();
  });
});

it("writes aligned one-stage f32 scalar arrays with exact bits and snapshot versions", () => {
  const { core, host } = createContext([], {
    uniforms: [{ name: "u_value[0]", type: GL.FLOAT, size: 2, vertexOffset: null, fragmentOffset: 4,
      arrayStride: 16, matrixStride: 0 }],
    vertexUniformBufferSize: 16, fragmentUniformBufferSize: 32,
  });
  const { program } = createLinkedProgram(core);
  core.invoke("useProgram", [program]);
  const first = core.invoke("getUniformLocation", [program, "u_value[0]"]);
  const second = core.invoke("getUniformLocation", [program, "u_value[1]"]);
  const floatBits = new Uint32Array([0xffa12345]);
  const signal = new Float32Array(floatBits.buffer)[0];
  for (const value of [-0, signal, 1 / 3, 1 / 3]) {
    core.invoke("uniform1f", [first, value]);
    core.invoke("uniform1f", [second, Infinity]);
    core.drawArrays!(GL.TRIANGLES, 0, 3);
  }
  const rounds = host.draw.mock.calls.map(([row]) => {
    expect(row.fragmentUniformUnchanged).toBe(false);
    return [...new Uint32Array(row.fragmentUniforms.buffer, row.fragmentUniforms.byteOffset, 8)];
  });
  const rounded = new Uint32Array(Float32Array.of(1 / 3).buffer)[0];
  expect(rounds).toEqual([0x8000_0000, 0xffe1_2345, rounded, rounded].map(word =>
    [0, word, 0, 0, 0, 0x7f80_0000, 0, 0]));
  expect(core.invoke("getUniform", [program, first])).toBe(Math.fround(1 / 3));
  expect(core.invoke("getUniform", [program, second])).toBe(Infinity);
  core.dispose();
});

describe("JS draw plans", () => {
  it("reuses only current vertex descriptors and keeps the published bytes and constants", () => {
    const { core, host } = createContext([
      { name: "position", type: GL.FLOAT_VEC2, size: 1, location: 0 },
      { name: "other", type: GL.FLOAT, size: 1, location: 1 },
    ]);
    const { program } = createLinkedProgram(core);
    const draw = (first = 0, count = 3, error: number = GL.NO_ERROR) => {
      const before = host.draw.mock.calls.length;
      core.invoke("drawArrays", [GL.TRIANGLES, first, count]);
      expect(core.getError()).toBe(error);
      expect(host.draw.mock.calls).toHaveLength(before + Number(!error && count > 0));
      return host.draw.mock.lastCall![0];
    };
    core.invoke("useProgram", [program]);
    const vao = core.invoke("createVertexArrayOES", []);
    core.invoke("bindVertexArrayOES", [vao]);
    const vertices = core.createBuffer()!;
    core.bindBuffer(GL.ARRAY_BUFFER, vertices);
    core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(36).fill(11), GL.STATIC_DRAW);
    core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 12, 4]); // Exactly 3 vertices.
    core.invoke("enableVertexAttribArray", [0]);
    const first = draw();
    expect(draw(1, 2).attributes).toBe(first.attributes);
    draw(1, 3, GL.INVALID_OPERATION);
    core.invoke("vertexAttribPointer", [1, 1, GL.FLOAT, false, 16, 16]); // Just 2 vertices.
    core.invoke("enableVertexAttribArray", [1]);
    draw(0, 3, GL.INVALID_OPERATION);
    core.invoke("disableVertexAttribArray", [1]);
    expect(draw().attributes[1]!.data).toBeNull();
    core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 12, 8]);
    draw(0, 3, GL.INVALID_OPERATION);
    const strided = draw(0, 2);
    expect(strided.attributes[0]!.offset).toBe(8);
    core.bufferData(GL.ARRAY_BUFFER, new Uint8Array(16).fill(22), GL.STATIC_DRAW);
    draw(0, 2, GL.INVALID_OPERATION);
    expect(draw(0, 1).attributes[0]!.data![0]).toBe(22);
    core.invoke("vertexAttrib2f", [1, 2, 3]);
    const constant = draw(0, 1);
    expect(constant.attributes[1]!.constant).toEqual([2, 3, 0, 1]);
    expect(first.attributes[1]!.constant).toEqual([0, 0, 0, 1]);
    expect(first.attributes[0]).toMatchObject({ offset: 4, stride: 12 });
    expect(first.attributes[0]!.data![0]).toBe(11);

    core.invoke("bindVertexArrayOES", [null]);
    const defaults = draw();
    expect(defaults.attributes[0]!.data).toBeNull();
    expect(defaults.attributes[1]!.constant).toBe(constant.attributes[1]!.constant);
    core.deleteBuffer(vertices);
    core.invoke("bindVertexArrayOES", [vao]);
    const retained = draw(0, 1);
    expect(retained.attributes[0]!.data).toBe(constant.attributes[0]!.data);
    expect(retained.attributes[0]!.bufferVersion).toBe(constant.attributes[0]!.bufferVersion);
    core.invoke("linkProgram", [program]);
    const relinked = draw(0, 1);
    expect(relinked.program).not.toBe(retained.program);
    expect(relinked.attributes).not.toBe(retained.attributes);
    core.invoke("deleteVertexArrayOES", [vao]);
    expect(draw().attributes[0]!.data).toBeNull();
    expect(core.markLost()).toBe(true);
    expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
    core.invoke("drawArrays", [-1, -1, -1]);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(host.draw.mock.lastCall![0].attributes[0]!.data).toBeNull();
  });

  it("revalidates index byte end and range max even when the descriptor can be reused", () => {
    const { core, host } = createContext();
    core.invoke("useProgram", [createLinkedProgram(core).program]);
    core.bindBuffer(GL.ARRAY_BUFFER, core.createBuffer());
    core.bufferData(GL.ARRAY_BUFFER, 24, GL.STATIC_DRAW);
    core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 0, 0]);
    const index = core.createBuffer();
    core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, index);
    core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2, 7]), GL.STATIC_DRAW);
    const invoke = (count: number, type: number = GL.UNSIGNED_BYTE, offset = 0) =>
      core.invoke("drawElements", [GL.TRIANGLES, count, type, offset]);
    const draw = (count: number, type?: number, offset?: number) => {
      invoke(count, type, offset);
      expect(core.getError()).toBe(GL.NO_ERROR);
      return host.draw.mock.lastCall![0];
    };
    core.invoke("enableVertexAttribArray", [0]);
    const first = draw(2);
    const larger = draw(3);
    expect(larger.indices).toBe(first.indices);
    expect([first.vertexCount, larger.vertexCount]).toEqual([2, 3]);
    expect(draw(2, GL.UNSIGNED_BYTE, 1).indices).not.toBe(first.indices);
    for (const count of [4, 5]) {
      invoke(count);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
    }
    invoke(0, 0);
    expect(core.getError()).toBe(GL.INVALID_ENUM);
    core.bufferSubData(GL.ELEMENT_ARRAY_BUFFER, 3, new Uint8Array([1]));
    const updated = draw(4);
    expect(updated.indices).not.toBe(larger.indices);
    expect(larger.indices!.data[3]).toBe(7);

    core.invoke("enableElementIndexUint", []);
    core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0xff, 0xff, 0xff, 0xff]), GL.STATIC_DRAW);
    invoke(1, GL.UNSIGNED_INT);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("disableVertexAttribArray", [0]);
    expect(draw(1, GL.UNSIGNED_INT)).toMatchObject({ vertexCount: 1, indices: null });
    invoke(2, GL.UNSIGNED_INT);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    const bytes = draw(1);
    const shorts = draw(1, GL.UNSIGNED_SHORT);
    expect(shorts.indices).not.toBe(bytes.indices);
    expect(draw(1, GL.UNSIGNED_SHORT).indices).toBe(shorts.indices);
    core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, core.createBuffer());
    core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0xff, 0xff, 0xff, 0xff]), GL.STATIC_DRAW);
    expect(draw(1, GL.UNSIGNED_SHORT).indices).not.toBe(shorts.indices);
  });

  it("reads the live default dimensions and validates before zero-count or culled draws", () => {
    const { core, host, surface } = createContext();
    core.invoke("useProgram", [createLinkedProgram(core).program]);
    const draw = (count = 3) => core.invoke("drawArrays", [GL.TRIANGLES, 0, count]);
    draw();
    const first = host.draw.mock.lastCall![0];
    draw();
    expect(host.draw.mock.lastCall![0].target).toBe(first.target);
    surface.width = 0;
    draw();
    expect(host.draw).toHaveBeenCalledTimes(2);
    surface.width = 65;
    surface.height = 33;
    draw();
    const resized = host.draw.mock.lastCall![0];
    expect(resized.target).toMatchObject({ width: 65, height: 33 });
    expect(first.target).toMatchObject({ width: 64, height: 32 });
    expect(resized.textures).toBe(first.textures);
    core.invoke("bindFramebuffer", [GL.FRAMEBUFFER, core.invoke("createFramebuffer", [])]);
    core.invoke("enableVertexAttribArray", [3]); // Enabled even though there is no active input at 3.
    draw(0);
    expect(core.getError()).toBe(GL.INVALID_OPERATION); // Missing binding comes before incomplete FBO.
    core.invoke("disableVertexAttribArray", [3]);
    core.bindBuffer(GL.ARRAY_BUFFER, core.createBuffer());
    core.invoke("vertexAttribPointer", [0, 2, GL.FLOAT, false, 0, 0]);
    core.invoke("enableVertexAttribArray", [0]);
    core.invoke("enable", [GL.CULL_FACE]);
    core.invoke("cullFace", [GL.FRONT_AND_BACK]);
    draw();
    expect(core.getError()).toBe(GL.INVALID_FRAMEBUFFER_OPERATION); // Before active bounds.
    draw(0);
    expect(core.getError()).toBe(GL.INVALID_FRAMEBUFFER_OPERATION);
    core.invoke("bindFramebuffer", [GL.FRAMEBUFFER, null]);
    draw();
    expect(core.getError()).toBe(GL.INVALID_OPERATION); // Bounds before culling.
    draw(0);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(host.draw).toHaveBeenCalledTimes(3);
  });

  it("invalidates default sampling on texture mutations and never skips FBO feedback checks", () => {
    const { core, host, resources } = createContext([], undefined, [
      { name: "image", type: GL.SAMPLER_2D, size: 1, textureBinding: 0, samplerBinding: 1 },
    ]);
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const uniform = () => core.invoke("getUniformLocation", [program, "image"]);
    const draw = (count = 3) => core.invoke("drawArrays", [GL.TRIANGLES, 0, count]);
    const sample = () => {
      draw();
      expect(core.getError()).toBe(GL.NO_ERROR);
      return host.draw.mock.lastCall![0].textures;
    };
    const minify = (filter: number) => core.invoke("texParameteri", [GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, filter]);
    const define = (type: number = GL.UNSIGNED_BYTE) => core.invoke("texImage2D",
      [GL.TEXTURE_2D, 0, GL.RGBA, 2, 2, 0, GL.RGBA, type, null]);
    const bind = (texture: unknown) => core.invoke("bindTexture", [GL.TEXTURE_2D, texture]);
    const empty = sample();
    expect(sample()).toBe(empty);
    const texture = core.invoke("createTexture", []);
    bind(texture);
    const undefinedImage = sample();
    expect(undefinedImage).not.toBe(empty);
    expect(undefinedImage[0]!.storage).toBeNull();
    define();
    expect(sample()).not.toBe(undefinedImage);
    minify(GL.NEAREST);
    const original = sample();
    expect(original[0]!.storage?.width).toBe(2);
    core.invoke("texSubImage2D", [GL.TEXTURE_2D, 0, 0, 0, 1, 1, GL.RGBA, GL.UNSIGNED_BYTE, new Uint8Array([1, 2, 3, 4])]);
    const updated = sample();
    expect(updated[0]!.storage).not.toBe(original[0]!.storage);
    expect(updated[0]!.storage!.update!.data).toEqual(new Uint8Array([1, 2, 3, 4]));
    core.invoke("copyTexSubImage2D", [GL.TEXTURE_2D, 0, 0, 0, 0, 0, 1, 1]);
    expect(sample()[0]!.storage?.copy).toMatchObject({ width: 1, height: 1 });
    core.invoke("copyTexImage2D", [GL.TEXTURE_2D, 0, GL.RGBA, 0, 0, 2, 2, 0]);
    expect(sample()[0]!.storage?.copy).toMatchObject({ width: 2, height: 2 });

    minify(GL.NEAREST_MIPMAP_NEAREST);
    const incomplete = sample();
    expect(incomplete[0]!.storage).toBeNull();
    core.invoke("generateMipmap", [GL.TEXTURE_2D]);
    const mipped = sample();
    expect(mipped[0]!.mipImages).toHaveLength(2);
    expect(sample()).toBe(mipped);
    core.invoke("uniform1i", [uniform(), 1]);
    const otherUnit = sample();
    expect(otherUnit[0]!.mipImages).toBeUndefined();
    core.invoke("uniform1iv", [uniform(), new Int32Array([0])]);
    const rebound = sample();
    expect(rebound[0]!.mipImages).toBe(mipped[0]!.mipImages);
    expect(rebound).not.toBe(mipped);
    core.invoke("uniform1i", [uniform(), 99]);
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    expect(sample()).toBe(rebound);

    const fbo = core.invoke("createFramebuffer", []);
    core.invoke("bindFramebuffer", [GL.FRAMEBUFFER, fbo]);
    core.invoke("framebufferTexture2D", [GL.FRAMEBUFFER, GL.COLOR_ATTACHMENT0, GL.TEXTURE_2D, texture, 0]);
    const draws = host.draw.mock.calls.length;
    for (const count of [0, 3]) {
      draw(count);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
    }
    expect(host.draw).toHaveBeenCalledTimes(draws);
    const apply = vi.spyOn(resources, "apply");
    core.invoke("clear", [GL.COLOR_BUFFER_BIT]);
    const write = apply.mock.lastCall?.[0];
    expect(write?.kind).toBe("write-texture");
    if (write?.kind === "write-texture") expect(write.version.contentVersion).toBe(write.previous.contentVersion + 1);
    core.invoke("bindFramebuffer", [GL.FRAMEBUFFER, null]);
    const afterClear = sample();
    expect(afterClear).not.toBe(rebound);
    expect(afterClear[0]!.mipImages).not.toBe(rebound[0]!.mipImages);
    expect(afterClear[0]!.mipImages).toEqual(rebound[0]!.mipImages); // Target writes retain GPU storage.
    core.invoke("linkProgram", [program]);
    expect(sample()).not.toBe(afterClear);
    core.invoke("deleteTexture", [texture]);
    expect(sample()[0]).toMatchObject({ storage: null });

    bind(core.invoke("createTexture", []));
    core.invoke("enableFloatTextures", []);
    define(GL.FLOAT);
    core.invoke("texParameterf", [GL.TEXTURE_2D, GL.TEXTURE_MIN_FILTER, GL.LINEAR]);
    expect(sample()[0]!.storage).toBeNull();
    core.invoke("enableFloatLinearTextures", []);
    expect(sample()[0]!.storage?.texelFormat).toBe("rgba32float");
    expect(original[0]!.parameters.minFilter).toBe(GL.NEAREST);
  });
});

describe("JS hot uniform setters", () => {
  it("resolves canonical and structural locations in the same generational slot table", () => {
    const layout = {
      uniforms: [{ name: "u", type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: null,
        arrayStride: 0, matrixStride: 0 }],
      vertexUniformBufferSize: 16, fragmentUniformBufferSize: 0,
    };
    const { core } = createContext([], layout);
    const { core: foreignCore } = createContext([], layout);
    const { program: foreignProgram } = createLinkedProgram(foreignCore);
    const foreign = foreignCore.invoke("getUniformLocation", [foreignProgram, "u"]);
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const loc = () => core.invoke("getUniformLocation", [program, "u"]) as UniformLocationHandle;
    const old = loc();
    const lookup = vi.spyOn(core as unknown as { findObjectSlot: (...args: unknown[]) => unknown }, "findObjectSlot");
    const set = (location: unknown, value = 1) => core.invoke("uniform1f", [location, value]);
    set(old, 2);
    set(null);
    expect(lookup).not.toHaveBeenCalled();
    set({ ...old }, 3);
    expect(lookup).not.toHaveBeenCalled();
    expect(core.invoke("getUniform", [program, old])).toBe(3);
    set(foreign);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    set(7);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    set(program);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("linkProgram", [program]);
    const fresh = loc();
    expect(fresh).toMatchObject({ slot: old.slot, generation: old.generation + 1 });
    lookup.mockClear();
    for (const stale of [old, { ...old }]) {
      set(stale);
      expect(core.getError()).toBe(GL.INVALID_OPERATION);
    }
    expect(lookup).not.toHaveBeenCalled();
    set(fresh, 4);
    expect(lookup).not.toHaveBeenCalled();
    expect(core.invoke("getUniform", [program, fresh])).toBe(4);
    core.invoke("deleteProgram", [program]);
    set(fresh, 5);
    expect(core.invoke("getUniform", [program, fresh])).toBe(5);
    core.invoke("useProgram", [null]);
    lookup.mockClear();
    set(fresh);
    expect(lookup).not.toHaveBeenCalled();
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.markLost();
    expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
    lookup.mockClear();
    const poison = { get kind() { throw new Error("lost context inspected a handle"); } };
    set(poison);
    core.invoke("uniform3fv", [poison, null]);
    expect(lookup).not.toHaveBeenCalled();
    expect(core.getError()).toBe(GL.NO_ERROR);
    foreignCore.dispose();
    core.dispose();
  });

  it("writes aligned matrix columns without overwriting padding or the other stage", () => {
    const { core, host } = createContext([], {
      uniforms: [
        { name: "m", type: GL.FLOAT_MAT3, size: 1, vertexOffset: 0, fragmentOffset: 16, arrayStride: 0, matrixStride: 16 },
        { name: "p", type: GL.FLOAT, size: 1, vertexOffset: 12, fragmentOffset: 28, arrayStride: 0, matrixStride: 0 },
        { name: "n", type: GL.FLOAT_MAT4, size: 1, vertexOffset: 48, fragmentOffset: null, arrayStride: 0, matrixStride: 16 },
      ],
      vertexUniformBufferSize: 112, fragmentUniformBufferSize: 64,
    });
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const loc = (name: string) => core.invoke("getUniformLocation", [program, name]);
    const m = loc("m"), n = loc("n");
    const values = new Float32Array([1, 2, 3, 4, -0, 6, 7, 8, 9]);
    const mat4 = Float32Array.from({ length: 16 }, (_, i) => i + 1);
    core.invoke("uniform1f", [loc("p"), 99]);
    core.invoke("uniformMatrix3fv", [m, false, values]);
    core.invoke("uniformMatrix4fv", [n, false, mat4]);
    expect(core.invoke("getUniform", [program, m])).toEqual(values);
    expect(core.invoke("getUniform", [program, n])).toEqual(mat4);
    core.drawArrays!(GL.TRIANGLES, 0, 3);
    const { vertexUniforms, fragmentUniforms } = host.draw.mock.lastCall![0];
    const words = (bytes: Uint8Array, offset: number) =>
      Array.from({ length: 12 }, (_, i) => new DataView(bytes.buffer, bytes.byteOffset).getFloat32(offset + i * 4, true));
    expect(words(vertexUniforms, 0)).toEqual([1, 2, 3, 99, 4, -0, 6, 0, 7, 8, 9, 0]);
    expect(words(fragmentUniforms, 16)).toEqual(words(vertexUniforms, 0));
    core.dispose();
  });

  it("keeps repeat proof after no-op raster setters and falls back on a real state change", () => {
    const { core, host } = createContext([]);
    const repeat = vi.fn<NonNullable<SemanticHost["drawRepeatUniforms"]>>(() => true);
    Object.assign(host, { drawRepeatUniforms: repeat });
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const draw = () => core.drawArrays!(GL.TRIANGLES, 0, 3);
    draw();
    const [anchor] = host.draw.mock.lastCall!;
    core.invoke("disable", [GL.BLEND]);
    core.invoke("enable", [GL.DITHER]);
    core.invoke("depthMask", [true]);
    core.invoke("colorMask", [true, true, true, true]);
    core.invoke("viewport", [0, 0, 64, 32]);
    core.invoke("scissor", [0, 0, 64, 32]);
    core.invoke("blendFunc", [GL.ONE, GL.ZERO]);
    core.invoke("blendFuncSeparate", [GL.ONE, GL.ZERO, GL.ONE, GL.ZERO]);
    core.invoke("cullFace", [GL.BACK]);
    core.invoke("frontFace", [GL.CCW]);
    core.invoke("depthFunc", [GL.LESS]);
    core.invoke("stencilMask", [0xffffffff]);
    draw();
    expect(host.draw).toHaveBeenCalledTimes(1);
    expect(repeat).toHaveBeenCalledExactlyOnceWith(anchor, expect.any(Uint8Array), expect.any(Uint8Array), true, false);
    core.invoke("depthMask", [false]);
    draw();
    expect(host.draw).toHaveBeenCalledTimes(2);
    expect(host.draw.mock.lastCall![0].state.depthMask).toBe(false);
    expect(anchor.state.depthMask).toBe(true);
    core.dispose();
  });

  it("offers live uniform stages to successful repeats and snapshots the latest bytes on fallback", () => {
    const { core, host } = createContext([], { uniforms: [
      { name: "v", type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: null, arrayStride: 0, matrixStride: 0 },
      { name: "f", type: GL.FLOAT, size: 1, vertexOffset: null, fragmentOffset: 0, arrayStride: 0, matrixStride: 0 },
    ], vertexUniformBufferSize: 16, fragmentUniformBufferSize: 16 });
    const read = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getFloat32(0, true);
    const rows: [number, number, boolean][] = [];
    const repeat = vi.fn<NonNullable<SemanticHost["drawRepeatUniforms"]>>((_anchor, v, f, clean) => {
      rows.push([read(v), read(f), clean]);
      return rows.length < 3;
    });
    Object.assign(host, { drawRepeatUniforms: repeat });
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const vertex = core.invoke("getUniformLocation", [program, "v"]);
    const fragment = core.invoke("getUniformLocation", [program, "f"]);
    const draw = () => core.drawArrays!(GL.TRIANGLES, 0, 3);
    draw();
    const [anchor] = host.draw.mock.lastCall!;
    core.invoke("uniform1f", [vertex, 1]);
    core.invoke("uniform1f", [fragment, 2]);
    draw();
    core.invoke("uniform1f", [vertex, 3]);
    draw();
    expect(host.draw).toHaveBeenCalledTimes(1);
    draw();
    expect(rows).toEqual([[1, 2, false], [3, 2, true], [3, 2, true]]);
    expect(repeat.mock.calls.every(row => row[0] === anchor)).toBe(true);
    expect(host.draw).toHaveBeenCalledTimes(2);
    const [fallback] = host.draw.mock.lastCall!;
    expect(read(anchor.vertexUniforms)).toBe(0);
    expect(read(anchor.fragmentUniforms)).toBe(0);
    expect(read(fallback.vertexUniforms)).toBe(3);
    expect(read(fallback.fragmentUniforms)).toBe(2);
    expect(fallback.fragmentUniformUnchanged).toBe(false);
    core.dispose();
  });

  it("preserves signed zero, NaN, arrays, bools, types and both packed stages", () => {
    const { core, host } = createContext([], {
      uniforms: [
        { name: "single[0]", type: GL.FLOAT, size: 2, vertexOffset: 0, fragmentOffset: null, arrayStride: 16, matrixStride: 0 },
        { name: "both", type: GL.FLOAT, size: 1, vertexOffset: 32, fragmentOffset: 0, arrayStride: 0, matrixStride: 0 },
        { name: "flag", type: GL.BOOL, size: 1, vertexOffset: 36, fragmentOffset: null, arrayStride: 0, matrixStride: 0 },
        { name: "vec", type: GL.FLOAT_VEC3, size: 1, vertexOffset: 48, fragmentOffset: 16, arrayStride: 0, matrixStride: 0 },
      ],
      vertexUniformBufferSize: 64, fragmentUniformBufferSize: 32,
    });
    const { program } = createLinkedProgram(core);
    core.invoke("useProgram", [program]);
    const location = (name: string) => core.invoke("getUniformLocation", [program, name]);
    const single = location("single[1]"), both = location("both"), flag = location("flag"), vec = location("vec");
    const query = (where: unknown) => core.invoke("getUniform", [program, where]);
    core.invoke("uniform1f", [single, -0]);
    core.invoke("uniform1f", [both, NaN]);
    core.invoke("uniform1f", [flag, -2]);
    core.invoke("uniform3fv", [vec, new Float32Array([NaN, -0, 3])]);
    core.invoke("uniform3fv", [null, null]);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(query(single)).toBe(-0);
    expect(query(both)).toBeNaN();
    expect(query(flag)).toBe(true);
    expect(query(vec)).toEqual(new Float32Array([NaN, -0, 3]));
    core.invoke("uniform1f", [vec, 7]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("uniform3fv", [single, new Float32Array(3)]);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("uniform3fv", [single, new Float32Array(2)]);
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    const { vertexUniforms, fragmentUniforms } = host.draw.mock.lastCall![0];
    const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const vertex = view(vertexUniforms), fragment = view(fragmentUniforms);
    expect(vertex.getFloat32(0, true)).toBe(0);
    expect(vertex.getFloat32(16, true)).toBe(-0);
    expect(vertex.getFloat32(32, true)).toBeNaN();
    expect(fragment.getFloat32(0, true)).toBeNaN();
    expect(vertex.getInt32(36, true)).toBe(1);
    for (const [stage, offset] of [[vertex, 48], [fragment, 16]] as const) {
      expect(stage.getFloat32(offset, true)).toBeNaN();
      expect(stage.getFloat32(offset + 4, true)).toBe(-0);
      expect(stage.getFloat32(offset + 8, true)).toBe(3);
    }
    core.invoke("uniform1f", [single, NaN]);
    expect(query(single)).toBeNaN();
    expect(vertex.getFloat32(16, true)).toBe(-0);
  });
});

it.each([true, false])("retains logical handle and draw semantics with typed dispatch = %s", typed => {
  const { core, host } = createContext([], {
    uniforms: [
      { name: "scalar", type: GL.FLOAT, size: 1, vertexOffset: 0, fragmentOffset: null, arrayStride: 0, matrixStride: 0 },
      { name: "vec", type: GL.FLOAT_VEC3, size: 1, vertexOffset: 16, fragmentOffset: 0, arrayStride: 0, matrixStride: 0 },
    ],
    vertexUniformBufferSize: 32, fragmentUniformBufferSize: 16,
  });
  const foreign = createContext();
  try {
    const { program, vertex } = createLinkedProgram(core);
    const other = createLinkedProgram(foreign.core);
    const foreignLoc = foreign.core.invoke("getUniformLocation", [other.program, "u_color"]) as UniformLocationHandle;
    const uniform = (name: string) => core.invoke("getUniformLocation", [program, name]) as UniformLocationHandle;
    const setScalar = (location: UniformLocationHandle, value: number) => typed
      ? core.uniform1f!(location, value) : core.invoke("uniform1f", [location, value]);
    const setVec = (location: UniformLocationHandle, value: Float32Array) => typed
      ? core.uniform3fv!(location, value) : core.invoke("uniform3fv", [location, value]);
    const arrays = () => typed ? core.drawArrays!(GL.TRIANGLES, 0, 3) : core.invoke("drawArrays", [GL.TRIANGLES, 0, 3]);
    const elements = (offset: number) => typed ? core.drawElements!(GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, offset)
      : core.invoke("drawElements", [GL.TRIANGLES, 3, GL.UNSIGNED_BYTE, offset]);

    core.invoke("useProgram", [program]);
    const value = uniform("scalar");
    const vec = uniform("vec");
    const values = new Float32Array([-0, 0.25, Infinity]);
    setScalar({ ...value }, -0); // Structural and canonical handles use the same validity rules.
    setVec(vec, values);
    values.fill(0);
    arrays();
    expect(core.invoke("getUniform", [program, vec])).toEqual(new Float32Array([-0, 0.25, Infinity]));
    expect(core.invoke("getUniform", [program, value])).toBe(-0);
    expect(core.getError()).toBe(GL.NO_ERROR);

    setVec(foreignLoc, values);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    const indices = core.createBuffer()!;
    core.bindBuffer(GL.ELEMENT_ARRAY_BUFFER, indices);
    core.bufferData(GL.ELEMENT_ARRAY_BUFFER, new Uint8Array([0, 1, 2]), GL.STATIC_DRAW);
    elements(-0x1_0000_0000);
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    elements(0x1_0000_0000);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);

    core.invoke("shaderSource", [vertex, "compile-failure"]);
    core.invoke("compileShader", [vertex]);
    core.invoke("linkProgram", [program]);
    setVec(vec, values);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    arrays();
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("shaderSource", [vertex, "vertex"]);
    core.invoke("compileShader", [vertex]);
    core.invoke("linkProgram", [program]);
    const relinked = uniform("vec");
    expect(core.invoke("getUniform", [program, relinked])).toEqual(new Float32Array(3));
    setVec({ ...vec }, values);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.invoke("deleteProgram", [program]);
    setVec({ ...relinked }, new Float32Array([1, 2, 3]));
    elements(0);
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(host.draw.mock.calls.map(([draw]) => [...new Float32Array(draw.fragmentUniforms.buffer,
      draw.fragmentUniforms.byteOffset, 3)])).toEqual([[-0, 0.25, Infinity], [1, 2, 3]]);
    core.invoke("useProgram", [null]);
    setVec(relinked, values);
    expect(core.getError()).toBe(GL.INVALID_OPERATION);

    core.markLost();
    expect(core.getError()).toBe(GL.CONTEXT_LOST_WEBGL);
    setVec(relinked, values);
    arrays();
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(host.draw).toHaveBeenCalledTimes(2);
  } finally {
    core.dispose();
    foreign.core.dispose();
  }
});

it('keeps one validated array proof through prefix decline and covered changes', () => {
  const f = repeatFixture();
  const range = vi.fn<NonNullable<SemanticHost['drawRangeRepeat']>>()
    .mockReturnValueOnce(false).mockReturnValue(true);
  Object.assign(f.host, { drawRangeRepeat: range });
  try {
    f.draw(false, 0, 1);
    const first = f.last(), proof = f.internal.lastDrawProof;
    f.draw(false, 0, 3);
    expect(range).toHaveBeenLastCalledWith(first, 0, 3, undefined, false);
    const expanded = f.last();
    expect(expanded).toMatchObject({ first: 0, count: 3, vertexCount: 3 });
    expect(expanded.attributes).toBe(first.attributes);
    f.draw(false, 1, 2);
    expect(range).toHaveBeenLastCalledWith(expanded, 1, 2, undefined, false);
    expect(f.host.draw).toHaveBeenCalledTimes(2);
    expect(f.internal.lastDrawProof).toBe(proof);
    f.draw(false, 1, 3);
    expect(f.core.getError()).toBe(GL.INVALID_OPERATION);
    f.draw(false, 0x7fff_ffff, 2);
    expect(f.core.getError()).toBe(GL.INVALID_OPERATION);
    f.draw(false, 0, -1);
    expect(f.core.getError()).toBe(GL.INVALID_VALUE);
    f.draw(false, 0x7fff_ffff, 0);
    expect(f.core.getError()).toBe(GL.NO_ERROR);
    expect(range).toHaveBeenCalledTimes(2);
    expect(f.host.draw).toHaveBeenCalledTimes(2);
  } finally { f.core.dispose(); }
});

it.each([
  ['VAO', ({ core }) => core.invoke('bindVertexArrayOES', [core.invoke('createVertexArrayOES', [])])],
  ['buffer', ({ core }) => core.bufferSubData(GL.ARRAY_BUFFER, 0, new Uint8Array([12]))],
  ['attribute', ({ core }) => core.invoke('disableVertexAttribArray', [0])],
  ['program', ({ core, program }) => core.invoke('linkProgram', [program])],
  ['FBO', ({ core }) => core.invoke('bindFramebuffer', [GL.FRAMEBUFFER, core.invoke('createFramebuffer', [])])],
  ['texture', ({ core }) => core.invoke('bindTexture', [GL.TEXTURE_2D, core.invoke('createTexture', [])])],
  ['raster', ({ core }) => core.invoke('viewport', [0, 0, 2, 2])],
  ['F uniforms', ({ core, program }) => core.invoke('uniform4f', [core.invoke('getUniformLocation', [program, 'u_color']), 1, 0, 0, 1])],
  ['surface', ({ surface }) => { surface.width++; }],
  ['loss', ({ core }) => core.markLost()],
] satisfies [string, (f: ReturnType<typeof repeatFixture>) => unknown][])(
  'revalidates a varying range after changing %s', (_name, change) => {
    const f = repeatFixture();
    const range = vi.fn(() => true);
    Object.assign(f.host, { drawRangeRepeat: range });
    try {
      f.draw(false);
      expect(f.internal.lastDrawProof).toBeDefined();
      change(f);
      f.draw(false, 1, 2);
      expect(range).not.toHaveBeenCalled();
    } finally { f.core.dispose(); }
  },
);
