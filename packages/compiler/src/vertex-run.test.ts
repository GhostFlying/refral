import { expect, it } from 'vitest';
import type { LinkedProgram, ProgramUniform } from '@refral/core-api';
import { buildVertexRunVariant } from './vertex-run.js';

const field = (name: string, type: number, vertexOffset: number, size = 1, arrayStride = 0, matrixStride = 0): ProgramUniform =>
  ({ name, type, size, vertexOffset, arrayStride, matrixStride, fragmentOffset: null });

const source = `
struct ANGLE_wrapped_float { @align(16) elem: f32 }
struct ANGLE_wrapped_vec2 { @align(16) elem: vec2<f32> }
struct ANGLE_wrapped_uvec2 { @align(16) elem: vec2<u32> }
struct _uNested { @align(16) _ugain: f32, @align(16) _uvalues: array<vec4<f32>, 2> }
struct ANGLE_DefaultUniformBlock {
  @align(16) _uf: array<ANGLE_wrapped_float, 3>,
  _uv: array<ANGLE_wrapped_vec2, 2>,
  _um: array<array<ANGLE_wrapped_vec2, 2>, 2>,
  _um3: mat3x3<f32>,
  _um4: mat4x4<f32>,
  _ux: vec3<f32>,
  _uy: f32,
  _ub: array<ANGLE_wrapped_uvec2, 2>,
  _unested: array<_uNested, 2>,
};
@group(0) @binding(0) var<uniform> ANGLE_defaultUniformBlock: ANGLE_DefaultUniformBlock;
struct ANGLE_Input_Annotated { @location(0) _ua: vec2<f32> };
struct Out { @invariant @builtin(position) pos: vec4<f32> };
fn get(i: u32) -> f32 { return (ANGLE_defaultUniformBlock)._uf[i].elem; }
// ANGLE_defaultUniformBlock is not a rewrite site in a comment.
@vertex fn wgslMain(input: ANGLE_Input_Annotated) -> Out { return Out(vec4<f32>(input._ua, get(1u), 1.0)); }
@vertex fn refralPointMain(@builtin(vertex_index) corner: u32) -> Out { return Out(vec4<f32>(get(corner))); }
`;
const linked = (): LinkedProgram => ({
  success: true, log: '', vertexWGSL: source, fragmentWGSL: 'untouched', fragmentEntryPoint: 'wgslMain',
  vertexEntryPoint: 'wgslMain', vertexUniformBufferSize: 400, fragmentUniformBufferSize: 0, driverUniformBufferSize: 32,
  attributes: [{ name: 'a', size: 1, location: 0, type: 35664 }], samplers: [],
  uniforms: [
    field('f', 5126, 0, 3, 16), field('v', 35664, 48, 2, 16), field('m', 35674, 80, 2, 32, 16),
    field('m3', 35675, 144, 1, 0, 16), field('m4', 35676, 192, 1, 0, 16),
    field('x', 35665, 256), field('y', 5126, 268), field('b', 35671, 272, 2, 16),
    field('nested[0].gain', 5126, 304), field('nested[0].values', 35666, 320, 2, 16),
    field('nested[1].gain', 5126, 352), field('nested[1].values', 35666, 368, 2, 16),
  ],
});

it('certifies padded arrays, nested leaves, vec3 plus scalar and all three matrix widths', () => {
  const program = linked();
  const variant = buildVertexRunVariant(program);
  expect(variant?.stride).toBe(400);
  expect(buildVertexRunVariant(program)).toBe(variant);
  expect(program.vertexWGSL).toBe(source);
  expect(program.fragmentWGSL).toBe('untouched');
  expect(variant?.wgsl).toContain('@group(0) @binding(0) var<storage, read> refralRows : array<ANGLE_DefaultUniformBlock>;');
  expect(variant?.wgsl).toContain('fn wgslMain(input: ANGLE_Input_Annotated, @builtin(instance_index) refralInstance : u32) -> Out {\n  refralRow = refralInstance;');
  expect(variant?.wgsl).toContain('(refralRows[refralRow])._uf[i].elem');
  expect(variant?.wgsl).toContain('// ANGLE_defaultUniformBlock is not a rewrite site');
  expect(variant?.wgsl).toContain('fn refralPointMain(@builtin(vertex_index)');
  expect(variant?.wgsl.split('@group(0)')[0]).toBe(source.split('@group(0)')[0]);
});

it('injects the parameter in a zero-attribute entry and honors explicit tail padding', () => {
  const program = linked();
  program.attributes = [];
  program.vertexWGSL = source.replace('input: ANGLE_Input_Annotated', '').replace('input._ua', 'vec2<f32>(0.0)')
    .replace('_unested: array<_uNested, 2>', '@size(112) _unested: array<_uNested, 2>');
  program.vertexUniformBufferSize = 416;
  expect(buildVertexRunVariant(program)?.wgsl).toContain('fn wgslMain(@builtin(instance_index) refralInstance : u32)');
});

it.each([
  [source.replace('@location(0) _ua', '@builtin(vertex_index) _ua'), 'selected builtin member'],
  [source.replace('input: ANGLE_Input_Annotated', '@builtin(instance_index) input: ANGLE_Input_Annotated'), 'selected instance ID'],
  [source.replace('get(1u)', 'textureStore(1u)'), 'unknown builtin'],
  [source.replace('get(1u)', 'atomicAdd(1u)'), 'side effect'],
  [source.replace('get(1u)', 'get(refralPointMain(0u).pos.x)'), 'point entry called transitively'],
  [source.replace('return (ANGLE_default', 'let p = &(ANGLE_defaultUniformBlock)._uf; return (ANGLE_default'), 'address-taking'],
  [source.replace('return (ANGLE_default', 'let p: ptr<uniform, f32>; return (ANGLE_default'), 'pointer type'],
  [source.replace('return (ANGLE_default', 'let refralRows = 0u; return (ANGLE_default'), 'injected name conflict'],
  [source.replace('return (ANGLE_default', 'let ANGLE_defaultUniformBlock = 0u; return (ANGLE_default'), 'shadowing'],
  [source + '@group(0) @binding(0) var<uniform> other: ANGLE_DefaultUniformBlock;', 'binding conflict'],
  [source + 'enable f16;', 'unknown declaration'],
  [source.replace('_uv: array<ANGLE_wrapped_vec2, 2>', '_uv: array<vec2<f32>, 2>'), 'unwrapped array'],
  [source.replace('_um: array<array<ANGLE_wrapped_vec2, 2>, 2>', '_um: array<mat2x2<f32>, 2>'), 'unpadded mat2'],
  [source.replace('ANGLE_wrapped_uvec2, 2', 'ANGLE_wrapped_float, 2'), 'incorrect bool representation'],
])('rejects unproved WGSL %s (%s)', (wgsl) => {
  const program = { ...linked(), vertexWGSL: wgsl };
  expect(buildVertexRunVariant(program)).toBeNull();
  expect(program.success).toBe(true);
});

it('rejects incorrect tail, offset, array stride, matrix stride and incomplete reflection independently', () => {
  const base = linked();
  expect(buildVertexRunVariant({ ...base, vertexUniformBufferSize: 416 })).toBeNull();
  for (const replacement of [field('f', 5126, 4, 3, 16), field('f', 5126, 0, 3, 4), field('f', 35674, 0, 3, 16, 8)]) {
    expect(buildVertexRunVariant({ ...base, uniforms: [replacement, ...base.uniforms.slice(1)] })).toBeNull();
  }
  expect(buildVertexRunVariant({ ...base, uniforms: base.uniforms.slice(1) })).toBeNull();
});
