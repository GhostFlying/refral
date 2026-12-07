import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const verificationRoutes = ['rust-dawn', 'angle-metal', 'angle-dawn'] as const;
export type VerificationRoute = typeof verificationRoutes[number];
export type AngleBackend = 'metal' | 'dawn';

function isVerificationRoute(value: string): value is VerificationRoute {
  return verificationRoutes.some(route => route === value);
}

export function parseVerificationRoutes(value: string): VerificationRoute[] {
  const routes = value.split(',');
  if (!routes.every(isVerificationRoute) || new Set(routes).size !== routes.length)
    throw new RangeError(`Expected distinct Node verification routes from ${verificationRoutes.join(',')}. Got: ${value}`);
  return routes;
}

export function angleBackendForRoute(route: VerificationRoute): AngleBackend | null {
  switch (route) {
    case 'angle-metal': return 'metal';
    case 'angle-dawn': return 'dawn';
    case 'rust-dawn': return null;
    default: throw new RangeError(`Unknown Node verification route: ${route}`);
  }
}

export interface AngleEnvironment {
  backend: AngleBackend;
  glRenderer: string;
  glVendor: string;
  glVersion: string;
  enabledExtensions: string[];
  requestableExtensions: string[];
}

export interface AngleContextOptions {
  backend?: AngleBackend;
  audit?: boolean;
  alpha?: boolean;
  depth?: boolean;
  stencil?: boolean;
  addonPath?: string;
}

// Raw GLES comparator, not a public WebGL facade or a Refral runtime fallback.
export interface AngleContext {
  renderer(): string;
  environment(): AngleEnvironment;
  diagnostics(): string[];
  drawCount(): number;
  memory(): Record<string, number>;
  getSupportedExtensions(): string[];
  dispose(): void;
}

export function createAngleContext(width: number, height: number, options: AngleContextOptions = {}): AngleContext {
  const { backend = 'dawn', audit = false, alpha = true, depth = true, stencil = false } = options;
  if (backend !== 'dawn' && backend !== 'metal') throw new RangeError(`Unknown ANGLE backend: ${backend}`);
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192))
    throw new RangeError('Invalid ANGLE target dimensions.');
  const here = new URL(import.meta.url);
  const addonPath = options.addonPath === undefined
    ? fileURLToPath(new URL(here.pathname.endsWith('/refral-node.mjs') ? './angle.node' : '../../../artifacts/node-dawn/angle.node', here))
    : resolve(options.addonPath);
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || process.version !== 'v24.14.0' ||
      process.versions.modules !== '137' || process.versions.v8 !== '13.6.233.17-node.41')
    throw new Error(`Node ANGLE needs the locked arm64 macOS Node 24.14.0 runtime (ABI 137, V8 13.6.233.17-node.41). Found ${process.version}, ${process.platform}/${process.arch}.`);
  let binding: { create(...args: [number, number, boolean, boolean, boolean, boolean, AngleBackend]): AngleContext };
  try {
    binding = createRequire(import.meta.url)(addonPath);
  } catch (cause) {
    throw new Error(`Could not load the Node ANGLE addon at ${addonPath}. Run pnpm native:build with the pinned Chromium components.`, { cause });
  }
  return binding.create(width, height, audit, alpha, depth, stencil, backend);
}
