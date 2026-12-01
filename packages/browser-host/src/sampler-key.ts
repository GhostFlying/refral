import { GL, type TextureParameters } from '@refral/core-api';

function wrapKey(mode: number): number {
  return mode === GL.REPEAT ? 0 : mode === GL.MIRRORED_REPEAT ? 1 : 2;
}

export function samplerKey({ minFilter, magFilter, wrapS, wrapT }: TextureParameters): number {
  const min = minFilter < GL.NEAREST_MIPMAP_NEAREST ? minFilter - GL.NEAREST : 2 + minFilter - GL.NEAREST_MIPMAP_NEAREST;
  return (((min * 2 + (magFilter - GL.NEAREST)) * 3 + wrapKey(wrapS)) * 3) + wrapKey(wrapT);
}
