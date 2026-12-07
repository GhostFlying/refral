import { expect, it } from 'vitest';
import type { LinkedProgram, ProgramUniform } from '@refral/core-api';
import { buildVertexRunVariant, buildTwoStageRunVariant, fragmentUsesImplicitGradients } from './vertex-run.js';

it.each(['textureSample', 'textureSampleBias', 'textureSampleCompare', 'dpdx', 'dpdxCoarse',
  'dpdyFine', 'fwidth', 'fwidthCoarse'])('guards %s even in a helper with spaced arguments', builtin => {
  expect(fragmentUsesImplicitGradients(`fn helper() { _ = ${builtin} /* gap */ (x); }`)).toBe(true);
});

it('does not confuse comments, identifier substrings or explicit sampling with implicit gradients', () => {
  expect(fragmentUsesImplicitGradients(`
    // fwidth(x) /* inside line comment
    /* nested /* textureSample(s) */ // inside block comment */
    fn helper() {
      _user_dpdx(0);
      textureSampleGrad(t, s, p, dx, dy);
      textureSampleLevel(t, s, p, 0.0);
      textureSampleCompareLevel(t, s, p, 0.0);
    }`)).toBe(false);
});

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

const lambertVertex = `
struct ANGLE_DefaultUniformBlock { @align(16) _uoffset: vec4<f32> };
@group(0) @binding(0) var<uniform> ANGLE_defaultUniformBlock: ANGLE_DefaultUniformBlock;
struct ANGLE_Input_Annotated { @location(0) _up: vec2<f32> };
struct Out {
  @invariant @builtin(position) pos: vec4<f32>,
  @location(0) view: vec3<f32>,
  @location(5) normal: vec3<f32>,
};
struct PointOut { @builtin(position) pos: vec4<f32>, @location(1) uv: vec2<f32> };
@vertex fn refralPointMain(@builtin(vertex_index) corner: u32) -> PointOut {
  return PointOut(vec4<f32>(f32(corner)), vec2<f32>(0.0));
}
@vertex fn wgslMain(input: ANGLE_Input_Annotated) -> Out {
  let p = vec4<f32>(input._up, 0.0, 1.0) + ANGLE_defaultUniformBlock._uoffset;
  if (p.x < 0.0) { return Out(p, vec3<f32>(1.0), vec3<f32>(0.0)); }
  return Out(p, vec3<f32>(0.0), vec3<f32>(1.0));
}
`;
const lambertFragment = `
struct _uDirectionalLight { @align(16) _udirection: vec3<f32>, @align(16) _ucolor: vec3<f32> };
struct ANGLE_DefaultUniformBlock {
  @align(16) _uflip: u32,
  @align(16) _udirectionalLights: array<_uDirectionalLight, 1>,
  @align(16) _udiffuse: vec3<f32>,
  @align(16) _uemissive: vec3<f32>,
  _uopacity: f32,
  @align(16) _uambientLightColor: vec3<f32>,
};
@group(0) @binding(1) var<uniform> ANGLE_defaultUniformBlock: ANGLE_DefaultUniformBlock;
struct _uIncidentLight { _ucolor: vec3<f32>, _udirection: vec3<f32>, _uvisible: bool };
struct _uReflectedLight { _udirectDiffuse: vec3<f32>, _uindirectDiffuse: vec3<f32> };
struct In { @location(0) view: vec3<f32>, @location(5) normal: vec3<f32>, @builtin(front_facing) front: bool };
struct Out { @location(0) color: vec4<f32> };
fn _ugetDirectionalLightInfo(light: _uDirectionalLight, directLight: ptr<function, _uIncidentLight>) {
  (*directLight)._ucolor = light._ucolor;
  (*directLight)._udirection = light._udirection;
  (*directLight)._uvisible = true;
}
fn _uRE_Direct_Lambert(light: _uIncidentLight, normal: vec3<f32>, reflectedLight: ptr<function, _uReflectedLight>) {
  (*reflectedLight)._udirectDiffuse += light._ucolor * max(dot(normal, light._udirection), 0.0);
}
fn _uRE_IndirectDiffuse_Lambert(ambient: vec3<f32>, reflectedLight: ptr<function, _uReflectedLight>) {
  (*reflectedLight)._uindirectDiffuse += ambient;
}
fn getLight(result: ptr<function, _uIncidentLight>) {
  _ugetDirectionalLightInfo(ANGLE_defaultUniformBlock._udirectionalLights[0u], result);
}
@fragment fn wgslMain(input: In) -> Out {
  var direct: _uIncidentLight;
  var reflected: _uReflectedLight;
  getLight(&direct);
  _uRE_Direct_Lambert(direct, input.normal + input.view, &reflected);
  _uRE_IndirectDiffuse_Lambert(ANGLE_defaultUniformBlock._uambientLightColor, &reflected);
  let diffuse = (reflected._udirectDiffuse + reflected._uindirectDiffuse) * ANGLE_defaultUniformBlock._udiffuse;
  if (input.front && ANGLE_defaultUniformBlock._uflip != 0u) {
    return Out(vec4<f32>(diffuse + ANGLE_defaultUniformBlock._uemissive, ANGLE_defaultUniformBlock._uopacity));
  }
  return Out(vec4<f32>(diffuse, 1.0));
}
`;
const lambert = (): LinkedProgram => ({
  ...linked(), vertexWGSL: lambertVertex, fragmentWGSL: lambertFragment,
  vertexUniformBufferSize: 16, fragmentUniformBufferSize: 96,
  uniforms: [field('offset', 35666, 0), ...[
    field('flip', 35670, 0), field('directionalLights[0].direction', 35665, 16),
    field('directionalLights[0].color', 35665, 32), field('diffuse', 35665, 48),
    field('emissive', 35665, 64), field('opacity', 5126, 76), field('ambientLightColor', 35665, 80),
  ].map(uniform => ({ ...uniform, fragmentOffset: uniform.vertexOffset, vertexOffset: null }))],
});

it('certifies Lambert-style typed inout helpers, all return paths and a sparse selected IO union', () => {
  const program = lambert();
  const vertex = buildVertexRunVariant(program);
  const pair = buildTwoStageRunVariant(program);
  expect(pair).toMatchObject({ vertex: { stride: 16 }, fragment: { stride: 96 },
    location: 1, locationLimit: 6, variables: 4, components: 11 });
  expect(pair?.vertex.wgsl).toContain('@location(1) @interpolate(flat) refralRowIndex: u32');
  expect(pair?.vertex.wgsl).toContain('let refralResult = refralRunEntry(input);');
  expect(pair?.vertex.wgsl).toContain('@vertex fn refralPointMain');
  expect(pair?.fragment.wgsl).toContain('@group(0) @binding(1) var<storage, read> refralRows');
  expect(pair?.fragment.wgsl).toContain('refralRow = refralRowIndex;\n  return refralRunEntry(input);');
  expect(buildTwoStageRunVariant(program)).toBe(pair);
  expect(buildVertexRunVariant(program)).toBe(vertex);
  expect(vertex?.wgsl).not.toContain('@interpolate(flat)');
  expect(program.fragmentWGSL).toBe(lambertFragment);
});

it.each([
  ['discard;', 'discard'],
  ['let forbidden = dpdx(1.0);', 'derivatives'],
  ['let forbidden = textureSample(t, s, vec2<f32>(0.0));', 'implicit LOD'],
  ['let forbidden = quadBroadcast(1u, 0u);', 'quad operation'],
  ['let forbidden = subgroupBroadcast(1u, 0u);', 'subgroup'],
  ['atomicAdd(&direct, 1);', 'atomic'],
  ['textureStore(t, vec2<i32>(0), vec4<f32>(0.0));', 'storage write'],
  ['var refralRunEntry: f32;', 'reserved'],
  ['var ANGLE_defaultUniformBlock: f32;', 'shadowing'],
  ['getLight(&ANGLE_defaultUniformBlock._udirectionalLights[0]);', 'uniform address'],
  ['getLight(&reflected);', 'wrong pointee'],
  ['let inferred = direct; getLight(&inferred);', 'unproved local address'],
  ['let outside = ANGLE_defaultUniformBlock._udirectionalLights[1];', 'row bounds'],
  ['let index = 0u; let outside = ANGLE_defaultUniformBlock._udirectionalLights[index];', 'dynamic bounds'],
])('rejects a fragment effect or access %s (%s) without poisoning V-only', (statement) => {
  const baseline = lambert();
  const program = { ...baseline, fragmentWGSL: baseline.fragmentWGSL.replace('getLight(&direct);', statement) };
  expect(buildTwoStageRunVariant(program)).toBeNull();
  expect(buildVertexRunVariant(program)).not.toBeNull();
  expect(buildTwoStageRunVariant(program)).toBeNull();
  expect(program.success).toBe(true);
});

it.each([
  ['@location(5) normal', '@location(0) normal'],
  ['@location(5) normal', '@location(4) normal'],
  ['@location(5) normal: vec3<f32>', '@location(5) normal: vec4<f32>'],
  ['@location(5) normal', '@location(5) @interpolate(linear) normal'],
  ['@builtin(front_facing)', '@builtin(primitive_index)'],
  ['@location(0) color', '@builtin(frag_depth) color'],
  ['@location(0) color', '@builtin(sample_mask) color'],
  ['ptr<function, _uIncidentLight>', 'ptr<storage, _uIncidentLight>'],
  ['(*directLight)._uvisible = true;', '(*directLight)._uinvalid = true;'],
  ['(*directLight)._uvisible = true;', '(*directLight)._ucolor[3] = 1.0;'],
  ['(*directLight)._uvisible = true;', 'let escape = directLight;'],
  ['_ugetDirectionalLightInfo(ANGLE_defaultUniformBlock._udirectionalLights[0u], result);', 'getLight(result);'],
  ['@align(16) _uambientLightColor:', '@align(32) _uambientLightColor:'],
  ['@binding(1) var<uniform>', '@binding(0) var<uniform>'],
])('rejects unproved fragment interface, helper or layout %s → %s', (original, replacement) => {
  const program = lambert();
  program.fragmentWGSL = program.fragmentWGSL.replace(original, replacement);
  expect(buildTwoStageRunVariant(program)).toBeNull();
});

it('accounts for full location occupancy, independent of variable counts and alternate point IO', () => {
  const program = lambert();
  const fields = Array.from({ length: 16 }, (_, i) => `@location(${i}) c${i}: vec3<f32>`);
  const values = Array.from({ length: 16 }, () => 'vec3<f32>(1.0)');
  program.vertexWGSL = lambertVertex
    .replace('@location(0) view: vec3<f32>,\n  @location(5) normal: vec3<f32>,', fields.join(', '))
    .replaceAll(/Out\(p, vec3<f32>\([01]\.0\), vec3<f32>\([01]\.0\)\)/g, `Out(p, ${values.join(', ')})`);
  expect(buildTwoStageRunVariant(program)).toMatchObject({ location: 16, locationLimit: 17, variables: 17, components: 49 });
});

it('rejects mismatched fragment offset, leaf collision, incomplete reflection and rounded stride', () => {
  for (const mutate of [
    (p: LinkedProgram) => { p.uniforms[2]!.fragmentOffset = 20; },
    (p: LinkedProgram) => { p.uniforms.push({ ...p.uniforms[2]! }); },
    (p: LinkedProgram) => { p.uniforms.pop(); },
    (p: LinkedProgram) => { p.fragmentUniformBufferSize = 92; },
  ]) {
    const program = lambert();
    mutate(program);
    expect(buildTwoStageRunVariant(program)).toBeNull();
    expect(buildVertexRunVariant(program)).not.toBeNull();
  }
});
