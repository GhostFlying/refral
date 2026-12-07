const combinedBinding = '@group(0) @binding(1)';
const declaration = combinedBinding + ' var<uniform> ANGLE_defaultUniformBlock : ANGLE_DefaultUniformBlock;';
const usesSlot3 = /@group\s*\(\s*(?:0*3|0[xX]0*3)[ui]?\s*\)/;

/** Accept only the pinned ANGLE declaration as a complete, unique, uncommented line. */
export function splitFragmentUniforms(vertex: string, fragment: string): string | null {
  if (usesSlot3.test(vertex) || usesSlot3.test(fragment)) return null;
  let found = -1, depth = 0;
  for (let i = 0; i < fragment.length;) {
    if (!depth && (i === 0 || fragment[i - 1] === '\n') && fragment.startsWith(declaration, i) &&
        (i + declaration.length === fragment.length || fragment[i + declaration.length] === '\n')) {
      if (found !== -1) return null;
      found = i;
      i += declaration.length;
    } else if (!depth && fragment.startsWith('//', i)) {
      const end = fragment.indexOf('\n', i);
      i = end < 0 ? fragment.length : end + 1;
    } else if (fragment.startsWith('/*', i)) {
      depth++;
      i += 2;
    } else if (depth && fragment.startsWith('*/', i)) {
      depth--;
      i += 2;
    } else i++;
  }
  return found < 0 || depth ? null :
    fragment.slice(0, found) + '@group(3) @binding(0)' + fragment.slice(found + combinedBinding.length);
}
