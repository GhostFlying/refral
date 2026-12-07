import { describe, expect, it, vi } from "vitest";
import { GL, SemanticContext } from "./index.js";
import type { Compiler, ProgramUniform, SemanticHost } from "@refral/core-api";

const uniforms: ProgramUniform[] = [
  { name: "u_values", type: GL.FLOAT_VEC2, size: 2, vertexOffset: 0, fragmentOffset: 0, arrayStride: 16, matrixStride: 0 },
  { name: "u_single", type: GL.FLOAT, size: 1, vertexOffset: 32, fragmentOffset: 32, arrayStride: 0, matrixStride: 0 },
  { name: "u_one", type: GL.FLOAT, size: 1, vertexOffset: 48, fragmentOffset: 48, arrayStride: 16, matrixStride: 0 },
  { name: "u_matrix", type: GL.FLOAT_MAT3, size: 2, vertexOffset: 64, fragmentOffset: 64, arrayStride: 48, matrixStride: 16 },
  { name: "u_integer", type: GL.INT_VEC4, size: 1, vertexOffset: 160, fragmentOffset: 160, arrayStride: 0, matrixStride: 0 },
  { name: "u_vertex", type: GL.FLOAT, size: 1, vertexOffset: 192, fragmentOffset: null, arrayStride: 0, matrixStride: 0 },
  { name: "u_vec3", type: GL.FLOAT_VEC3, size: 1, vertexOffset: 208, fragmentOffset: 288, arrayStride: 0, matrixStride: 0 },
  { name: "u_mat3", type: GL.FLOAT_MAT3, size: 1, vertexOffset: 224, fragmentOffset: 192, arrayStride: 0, matrixStride: 16 },
  { name: "u_mat4", type: GL.FLOAT_MAT4, size: 1, vertexOffset: 272, fragmentOffset: 304, arrayStride: 0, matrixStride: 16 },
  { name: "u_bool", type: GL.BOOL_VEC4, size: 1, vertexOffset: 176, fragmentOffset: 176, arrayStride: 0, matrixStride: 0 },
  { name: "u_color", type: GL.FLOAT_VEC4, size: 1, vertexOffset: null, fragmentOffset: 368, arrayStride: 0, matrixStride: 0 },
  { name: "u_unmapped", type: GL.FLOAT_VEC3, size: 1, vertexOffset: null, fragmentOffset: null, arrayStride: 0, matrixStride: 0 },
  { name: "u_fragment_mat3", type: GL.FLOAT_MAT3, size: 1, vertexOffset: null, fragmentOffset: 384, arrayStride: 0, matrixStride: 16 },
  { name: "u_fragment_mat4", type: GL.FLOAT_MAT4, size: 1, vertexOffset: null, fragmentOffset: 432, arrayStride: 0, matrixStride: 16 },
];

function createContext() {
  let activeFragment = true;
  const host = {
    limits: { maxTextureDimension2D: 4096 },
    draw: vi.fn<SemanticHost["draw"]>(), clear() {}, flush() {}, finish() {}, replaceStorage() {}, retireStorage() {}, retireDepth() {},
  } satisfies SemanticHost;
  const compiler: Compiler = {
    compile(source, stage) {
      return { source, stage, success: true, log: "", version: 1, wgsl: "", attributes: [], uniforms: [],
        varyings: [], outputs: [], uniformBufferSize: 192 };
    },
    link() {
      return { success: true, log: "", vertexWGSL: "", fragmentWGSL: "", vertexEntryPoint: "main", fragmentEntryPoint: "main",
        attributes: [], uniforms: activeFragment ? uniforms : uniforms.filter(u => u.fragmentOffset === null), samplers: [{ name: "u_texture", type: GL.SAMPLER_2D, size: 1, samplerBinding: 0, textureBinding: 1 }],
        vertexUniformBufferSize: 336, fragmentUniformBufferSize: activeFragment ? 496 : 0, driverUniformBufferSize: 32 };
    },
  };
  const core = new SemanticContext({ width: 64, height: 32 }, host, compiler, {}, {
    vertexAttributes: 4, vertexUniformVectors: 128, fragmentUniformVectors: 64,
    varyingVectors: 8, vertexTextureUnits: 4, fragmentTextureUnits: 4, combinedTextureUnits: 4,
  });
  function createProgram(fragment = true) {
    activeFragment = fragment;
    const program = core.createProgram()!;
    for (const type of [GL.VERTEX_SHADER, GL.FRAGMENT_SHADER]) {
      const shader = core.createShader(type)!;
      core.shaderSource(shader, "shader");
      core.compileShader(shader);
      core.attachShader(program, shader);
    }
    core.linkProgram(program);
    return program;
  }
  const program = createProgram();
  core.useProgram(program);
  return { core, host, program, createProgram };
}

describe("JS typed uniform semantics", () => {
  it("ignores complete excess array elements from a base or nonzero element location", () => {
    const { core, program } = createContext();
    const base = core.getUniformLocation(program, "u_values")!;
    core.uniform2fv(base, new Float32Array([1, 2, 3, 4, 5, 6]));
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(core.getUniform(program, base)).toEqual(new Float32Array([1, 2]));
    const second = core.getUniformLocation(program, "u_values[1]")!;
    expect(core.getUniform(program, second)).toEqual(new Float32Array([3, 4]));
    core.uniform2fv(second, new Float32Array([7, 8, 9, 10]));
    expect(core.getUniform(program, second)).toEqual(new Float32Array([7, 8]));
    expect(core.getUniform(program, base)).toEqual(new Float32Array([1, 2]));
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("distinguishes an array of length one by its reflected stride", () => {
    const { core, program } = createContext();
    const array = core.getUniformLocation(program, "u_one")!;
    core.uniform1fv(array, new Float32Array([3, 4]));
    expect(core.getError()).toBe(GL.NO_ERROR);
    expect(core.getUniform(program, array)).toBe(3);
    expect(core.getActiveUniform(program, 2)).toEqual({ name: "u_one[0]", type: GL.FLOAT, size: 1 });
    const scalar = core.getUniformLocation(program, "u_single")!;
    core.uniform1fv(scalar, new Float32Array([8, 9]));
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.getUniform(program, scalar)).toBe(0);
  });

  it("packs matrix array columns and strides while ignoring excess complete matrices", () => {
    const { core, host, program } = createContext();
    const location = core.getUniformLocation(program, "u_matrix")!;
    const values = new Float32Array(Array.from({ length: 27 }, (_, i) => i + 1));
    core.uniformMatrix3fv(location, false, values);
    expect(core.getError()).toBe(GL.NO_ERROR);
    core.drawArrays(GL.TRIANGLES, 0, 3);
    const bytes = host.draw.mock.calls[0]![0].vertexUniforms;
    const packed = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    expect(Array.from(packed.slice(16, 28))).toEqual([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]);
    expect(Array.from(packed.slice(28, 40))).toEqual([10, 11, 12, 0, 13, 14, 15, 0, 16, 17, 18, 0]);
    const second = core.getUniformLocation(program, "u_matrix[1]")!;
    const queried = core.getUniform(program, second) as Float32Array;
    expect(queried).toEqual(values.slice(9, 18));
    queried.fill(0);
    expect(core.getUniform(program, second)).toEqual(values.slice(9, 18));
  });

  it("preserves exact i32 values in queries and execution packing", () => {
    const { core, host, program } = createContext();
    const location = core.getUniformLocation(program, "u_integer")!;
    const values = new Int32Array([-2147483648, 2147483647, 16777217, -1]);
    core.uniform4iv(location, values);
    expect(core.getUniform(program, location)).toEqual(values);
    core.drawArrays(GL.TRIANGLES, 0, 3);
    const bytes = host.draw.mock.calls[0]![0].vertexUniforms;
    const packed = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    expect(packed.slice(40, 44)).toEqual(values);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("converts bool float inputs by zero comparison and returns boolean query values", () => {
    const { core, host, program } = createContext();
    const location = core.getUniformLocation(program, "u_bool")!;
    core.uniform4fv(location, new Float32Array([0, -0, NaN, Infinity]));
    expect(core.getUniform(program, location)).toEqual([false, false, true, true]);
    core.drawArrays(GL.TRIANGLES, 0, 3);
    const bytes = host.draw.mock.calls[0]![0].vertexUniforms;
    const packed = new Int32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    expect(packed.slice(44, 48)).toEqual(new Int32Array([0, 0, 1, 1]));
    core.uniform4iv(location, new Int32Array([0, -1, 1, 2]));
    expect(core.getUniform(program, location)).toEqual([false, true, true, true]);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("queries a linked non-current program without changing either program's values", () => {
    const { core, program, createProgram } = createContext();
    const first = core.getUniformLocation(program, "u_single")!;
    core.uniform1f(first, 0.25);
    const secondProgram = createProgram();
    const second = core.getUniformLocation(secondProgram, "u_single")!;
    core.useProgram(secondProgram);
    core.uniform1f(second, 0.75);
    expect(core.getUniform(program, first)).toBe(0.25);
    expect(core.getUniform(secondProgram, second)).toBe(0.75);
    expect(core.getParameter(GL.CURRENT_PROGRAM)).toBe(secondProgram);
    expect(core.getError()).toBe(GL.NO_ERROR);
  });

  it("validates sampler type and unit range while preserving the previous valid unit", () => {
    const { core, program } = createContext();
    const location = core.getUniformLocation(program, "u_texture")!;
    core.uniform1iv(location, new Int32Array([3]));
    expect(core.getUniform(program, location)).toBe(3);
    core.uniform1i(location, 4);
    expect(core.getError()).toBe(GL.INVALID_VALUE);
    core.uniform1fv(location, new Float32Array([1]));
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    core.uniform1iv(location, new Int32Array([0, 1]));
    expect(core.getError()).toBe(GL.INVALID_OPERATION);
    expect(core.getUniform(program, location)).toBe(3);
  });
});

it('stores mapped floats only in owned stage bytes and keeps unmapped queries', () => {
  const { core, host, program } = createContext();
  const scalar = core.getUniformLocation(program, 'u_vertex')!;
  const color = core.getUniformLocation(program, 'u_color')!;
  const mat3 = core.getUniformLocation(program, 'u_fragment_mat3')!;
  const mat4 = core.getUniformLocation(program, 'u_fragment_mat4')!;
  const unmapped = core.getUniformLocation(program, 'u_unmapped')!;
  const data = Float32Array.from({ length: 16 }, (_, i) => i + 1);
  core.uniform1f(scalar, 1 / 3);
  core.uniform4fv(color, data.subarray(1, 5));
  core.uniformMatrix3fv(mat3, false, data.subarray(0, 9));
  core.uniformMatrix4fv(mat4, false, data);
  core.uniform3f(unmapped, 1 / 3, -0, 2);
  data.fill(0);
  for (const location of [scalar, color, mat3, mat4]) {
    expect(location.target).toHaveProperty('values', undefined);
  }
  expect(core.getUniform(program, scalar)).toBe(Math.fround(1 / 3));
  expect(core.getUniform(program, color)).toEqual(Float32Array.of(2, 3, 4, 5));
  expect(core.getUniform(program, mat3)).toEqual(Float32Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9));
  expect(core.getUniform(program, mat4)).toEqual(Float32Array.from({ length: 16 }, (_, i) => i + 1));
  expect(core.getUniform(program, unmapped)).toEqual(Float32Array.of(1 / 3, -0, 2));
  core.drawArrays(GL.TRIANGLES, 0, 3);
  const old = host.draw.mock.lastCall![0];
  core.uniform4fv(color, Float32Array.of(6, 7, 8, 9));
  core.drawArrays(GL.TRIANGLES, 0, 3);
  expect(new DataView(old.fragmentUniforms.buffer, old.fragmentUniforms.byteOffset).getFloat32(368, true)).toBe(2);
  expect(core.getUniform(program, color)).toEqual(Float32Array.of(6, 7, 8, 9));
});

it("only reuses an adjacent active fragment snapshot at the same executable version", () => {
  const { core, host, program, createProgram } = createContext();
  const other = createProgram();
  const inactive = createProgram(false);
  const color = core.getUniformLocation(program, "u_single")!;
  const vertex = core.getUniformLocation(program, "u_vertex")!;
  const sampler = core.getUniformLocation(program, "u_texture")!;
  const matrix = core.getUniformLocation(program, "u_matrix")!;
  const draw = (reuse: boolean) => {
    core.drawArrays(GL.TRIANGLES, 0, 3);
    const op = host.draw.mock.lastCall![0];
    expect(op.fragmentUniformUnchanged).toBe(reuse);
    return op.fragmentUniforms;
  };
  const read = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset).getFloat32(32, true);
  core.uniform1f(color, 0.25);
  const first = draw(false);
  expect(draw(true)).toBe(first);
  core.flush();
  core.uniform1f(vertex, 0.5);
  core.uniform1i(sampler, 1);
  core.uniform1f(null, 1);
  core.uniform2f(color, 1, 1);
  expect(core.getError()).toBe(GL.INVALID_OPERATION);
  core.uniformMatrix3fv(matrix, true, new Float32Array(9));
  expect(core.getError()).toBe(GL.INVALID_VALUE);
  expect(draw(true)).toBe(first);
  core.uniform1f(color, 0.25); // A valid same-value write is still a new version.
  expect(draw(false)).not.toBe(first);
  core.uniform1fv(color, new Float32Array([0.75]));
  const updated = draw(false);
  expect([read(first), read(updated)]).toEqual([0.25, 0.75]);
  core.useProgram(other);
  expect(read(draw(false))).toBe(0);
  core.useProgram(program);
  expect(read(draw(false))).toBe(0.75);
  core.useProgram(inactive);
  expect(draw(false)).toHaveLength(0);
  core.useProgram(program);
  expect(read(draw(false))).toBe(0.75);

  program.fragmentUniformVersion = Number.MAX_SAFE_INTEGER - 1;
  const last = draw(false);
  expect(draw(true)).toBe(last);
  core.uniform1f(color, 0.5);
  expect(read(draw(false))).toBe(0.5);
  expect(read(draw(false))).toBe(0.5);
  core.uniform1f(color, 0.125);
  expect(read(draw(false))).toBe(0.125);
  expect(program.fragmentUniformVersion).toBe(Number.MAX_SAFE_INTEGER);
  // Restore the linked fragment layout before relinking this program.
  createProgram();
  core.linkProgram(program);
  expect(read(draw(false))).toBe(0);
  expect(read(draw(true))).toBe(0);
});

it("packs single vec3, mat3 and mat4 at independent reflected stage offsets", () => {
  const { core, host, program } = createContext();
  const vec3 = core.getUniformLocation(program, "u_vec3")!;
  const mat3 = core.getUniformLocation(program, "u_mat3")!;
  const mat4 = core.getUniformLocation(program, "u_mat4")!;
  const vector = new Float32Array([-0, 0.75, Infinity]);
  const matrix3 = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const matrix4 = Float32Array.from({ length: 16 }, (_, i) => i + 1);
  const draw = () => {
    core.drawArrays(GL.TRIANGLES, 0, 3);
    return host.draw.mock.lastCall![0];
  };
  core.uniform3fv(vec3, vector);
  core.uniformMatrix3fv(mat3, false, matrix3);
  core.uniformMatrix4fv(mat4, false, matrix4);
  const first = draw();
  expect(draw().fragmentUniformUnchanged).toBe(true);
  const read = (bytes: Uint8Array, offset: number, length: number) =>
    [...new Float32Array(bytes.buffer, bytes.byteOffset + offset, length)];
  for (const [bytes, offsets] of [[first.vertexUniforms, [208, 224, 272]],
    [first.fragmentUniforms, [288, 192, 304]]] as const) {
    expect(read(bytes, offsets[0], 4)).toEqual([-0, 0.75, Infinity, 0]);
    expect(read(bytes, offsets[1], 12)).toEqual([1, 2, 3, 0, 4, 5, 6, 0, 7, 8, 9, 0]);
    expect(read(bytes, offsets[2], 16)).toEqual([...matrix4]);
  }

  // A non-typed ArrayLike exercises the component path with the same logical values.
  core.uniform3fv(vec3, [...vector]);
  core.uniformMatrix3fv(mat3, false, [...matrix3]);
  core.uniformMatrix4fv(mat4, false, [...matrix4]);
  const second = draw();
  expect(second.fragmentUniformUnchanged).toBe(false);
  expect(second.vertexUniforms).toEqual(first.vertexUniforms);
  expect(second.fragmentUniforms).toEqual(first.fragmentUniforms);
  expect(core.getUniform(program, vec3)).toEqual(vector);
  expect(core.getUniform(program, mat3)).toEqual(matrix3);
  expect(core.getUniform(program, mat4)).toEqual(matrix4);
  vector.fill(0); matrix3.fill(0); matrix4.fill(0);
  expect(core.getUniform(program, vec3)).toEqual(new Float32Array([-0, 0.75, Infinity]));

  core.uniformMatrix3fv(mat3, true, new Float32Array(1));
  expect(core.getError()).toBe(GL.INVALID_VALUE);
  core.uniformMatrix3fv(mat3, false, new Float32Array(1));
  expect(core.getError()).toBe(GL.INVALID_VALUE);
  core.uniformMatrix4fv(vec3, false, matrix4);
  expect(core.getError()).toBe(GL.INVALID_OPERATION);
  core.uniform3fv(vec3, new Float32Array(6));
  expect(core.getError()).toBe(GL.INVALID_OPERATION);
  expect(draw().fragmentUniformUnchanged).toBe(true);
  core.uniform3f(vec3, -0, 0.75, Infinity);
  expect(draw().fragmentUniformUnchanged).toBe(false);
});
