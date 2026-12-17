// Only accept raw canonical base64, never a URL or a MIME type from the provider.
export function pixImage(value: unknown) {
  if (
    typeof value !== 'string' ||
    value.length < 44 ||
    value.length > 349528 ||
    value.length % 4 !== 0
  )
    return;
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > 256 * 1024 || bytes.toString('base64') !== value) return;
  const square = (width: number, height: number) =>
    width === height && width >= 21 && width <= 2048;
  if (
    bytes.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452' &&
    square(bytes.readUInt32BE(16), bytes.readUInt32BE(20)) &&
    bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
  )
    return 'data:image/png;base64,' + value;
  if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
  // Read the dimensions of baseline or progressive JPEG before accepting it.
  for (let i = 2; i + 9 < bytes.length;) {
    if (bytes[i] !== 0xff) return;
    const marker = bytes[i + 1],
      size = bytes.readUInt16BE(i + 2);
    if (size < 2 || i + 2 + size > bytes.length || marker === 0xda) return;
    if (marker === 0xc0 || marker === 0xc2) {
      if (size >= 11 && square(bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 7)))
        return 'data:image/jpeg;base64,' + value;
      return;
    }
    i += 2 + size;
  }
}
