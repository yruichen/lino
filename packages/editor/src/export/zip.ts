// A minimal ZIP writer for export packages such as Word documents: entries are stored
// without compression, which every reader accepts, so no compression library is needed.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < data.length; index++) crc = CRC_TABLE[(crc ^ data[index]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array | string;
}

/** The entries as one stored ZIP archive, in the order given. */
export function storedZip(entries: readonly ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const files = entries.map(entry => {
    const name = encoder.encode(entry.name),
      data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    return { name, data, crc: crc32(data) };
  });
  const size = files.reduce(
    (total, file) => total + 30 + file.name.length + file.data.length + 46 + file.name.length,
    22,
  );
  if (files.length > 0xffff || size > 0xffffffff) throw new RangeError('The archive is too large.');
  const out = new Uint8Array(size),
    view = new DataView(out.buffer);
  let at = 0;
  const u16 = (value: number) => {
    view.setUint16(at, value, true);
    at += 2;
  };
  const u32 = (value: number) => {
    view.setUint32(at, value, true);
    at += 4;
  };
  // 1980-01-01 00:00, so the same document always gives the same bytes.
  const TIME = 0,
    DATE = (0 << 9) | (1 << 5) | 1;
  const offsets: number[] = [];
  for (const file of files) {
    offsets.push(at);
    u32(0x04034b50);
    u16(20);
    u16(0x0800); // names are UTF-8
    u16(0); // stored
    u16(TIME);
    u16(DATE);
    u32(file.crc);
    u32(file.data.length);
    u32(file.data.length);
    u16(file.name.length);
    u16(0);
    out.set(file.name, at);
    at += file.name.length;
    out.set(file.data, at);
    at += file.data.length;
  }
  const directory = at;
  files.forEach((file, index) => {
    u32(0x02014b50);
    u16(20);
    u16(20);
    u16(0x0800);
    u16(0);
    u16(TIME);
    u16(DATE);
    u32(file.crc);
    u32(file.data.length);
    u32(file.data.length);
    u16(file.name.length);
    u16(0);
    u16(0);
    u16(0);
    u16(0);
    u32(0);
    u32(offsets[index]);
    out.set(file.name, at);
    at += file.name.length;
  });
  const directorySize = at - directory;
  u32(0x06054b50);
  u16(0);
  u16(0);
  u16(files.length);
  u16(files.length);
  u32(directorySize);
  u32(directory);
  u16(0);
  return out;
}
