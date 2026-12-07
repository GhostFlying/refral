export type ShaderStage = "vertex" | "fragment";

export interface UniformBlockMember {
  name: string;
  type: number;
  size: number;
  offset: number;
  arrayStride: number;
  matrixStride: number;
}

export interface ShaderVariable extends UniformBlockMember {
  mappedName: string;
  structName?: string;
  isArray: boolean;
  active: boolean;
  staticUse?: boolean;
  invariant?: boolean;
  precision: number;
  fields: ShaderVariable[];
}

export interface CompiledShader {
  success: boolean;
  log: string;
  source: string;
  stage: ShaderStage;
  version: 1 | 2;
  wgsl: string;
  attributes: ShaderVariable[];
  uniforms: ShaderVariable[];
  varyings: ShaderVariable[];
  outputs: ShaderVariable[];
  uniformBufferSize: number;
  uniformPackingError?: string;
  structUniforms?: UniformBlockMember[];
}

export interface ProgramAttribute {
  name: string;
  type: number;
  size: number;
  location: number;
}

export interface ProgramUniform {
  name: string;
  type: number;
  size: number;
  vertexOffset: number | null;
  fragmentOffset: number | null;
  arrayStride: number;
  matrixStride: number;
}

export interface ProgramSampler {
  name: string;
  type: number;
  size: number;
  /** Each successive array element uses the next pair of bindings (+2). */
  samplerBinding: number;
  textureBinding: number;
}

export interface RunStageVariant {
  readonly wgsl: string;
  readonly entryPoint: string;
  /** Certifies the identical physical stage UBO as a dense storage array element. */
  readonly stride: number;
}

export type VertexRunVariant = RunStageVariant;

export interface TwoStageRunVariant {
  readonly vertex: RunStageVariant;
  readonly fragment: RunStageVariant;
  /** Required location bound, stage counts (including reserved builtins), and legacy component count. */
  readonly location: number;
  readonly locationLimit: number;
  readonly variables: number;
  readonly components: number;
}

export interface LinkedProgram {
  /** A fragment builtin observes implicit gradients or derivatives. Missing metadata cannot certify fusion. */
  readonly fragmentUsesImplicitGradients?: boolean;
  /** Private optional executable, built lazily without changing the linked shader or its diagnostics. */
  readonly buildVertexRunVariant?: (linked: LinkedProgram) => VertexRunVariant | null;
  readonly buildTwoStageRunVariant?: (linked: LinkedProgram) => TwoStageRunVariant | null;
  success: boolean;
  log: string;
  vertexWGSL: string;
  fragmentWGSL: string;
  vertexEntryPoint: string;
  fragmentEntryPoint: string;
  attributes: ProgramAttribute[];
  uniforms: ProgramUniform[];
  samplers: ProgramSampler[];
  vertexUniformBufferSize: number;
  fragmentUniformBufferSize: number;
  driverUniformBufferSize: number;
}

export const SHADER_EXTENSIONS = {
  derivatives: 1 << 0,
  fragmentDepth: 1 << 1,
  textureLod: 1 << 2,
} as const;

export const DERIVATIVE_HINT_OES = 0x8b8b;

export interface Compiler {
  readonly shaderExtensionMask?: number;
  compile(source: string, stage: ShaderStage, version?: 1 | 2, extensions?: number): CompiledShader;
  link(vertex: CompiledShader, fragment: CompiledShader,
    attributeLocations?: Record<string, number>): LinkedProgram;
}
