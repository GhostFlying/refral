export function flipRows(data: Uint8Array, width: number, height: number) {
  const top = new Uint8Array(data.length);
  const row = width * 4;
  for (let y = 0; y < height; y++)
    top.set(data.subarray(y * row, (y + 1) * row), (height - 1 - y) * row);
  return top;
}
