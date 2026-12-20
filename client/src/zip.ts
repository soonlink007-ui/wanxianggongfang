// 极简 ZIP 读写（替代 JSZip：其打包代码含 new Function，空间运行时不允许）。
// 写入用 store（不压缩）方式，OOXML 文件照常被 Office 打开；
// 读取用浏览器原生 DecompressionStream 解 deflate。
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export class ZipWriter {
  private files: { path: string; data: Uint8Array }[] = [];
  file(path: string, data: Uint8Array | string) {
    this.files.push({ path, data: typeof data === "string" ? new TextEncoder().encode(data) : data });
  }
  async generateAsync(opts: { type: "blob"; mimeType?: string }): Promise<Blob> {
    const chunks: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    const u16 = (v: number) => new Uint8Array([v & 0xff, (v >>> 8) & 0xff]);
    const u32 = (v: number) => new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]);
    const push = (arr: Uint8Array[], ...parts: Uint8Array[]) => { for (const p of parts) arr.push(p); };
    for (const f of this.files) {
      const name = new TextEncoder().encode(f.path);
      const crc = crc32(f.data);
      const local = [
        u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21),
        u32(crc), u32(f.data.length), u32(f.data.length), u16(name.length), u16(0), name,
      ];
      const localSize = local.reduce((s, p) => s + p.length, 0);
      push(chunks, ...local, f.data);
      push(central,
        u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21),
        u32(crc), u32(f.data.length), u32(f.data.length), u16(name.length),
        u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name);
      offset += localSize + f.data.length;
    }
    const centralSize = central.reduce((s, p) => s + p.length, 0);
    const end = [
      u32(0x06054b50), u16(0), u16(0), u16(this.files.length), u16(this.files.length),
      u32(centralSize), u32(offset), u16(0),
    ];
    return new Blob([...chunks, ...central, ...end] as BlobPart[], { type: opts.mimeType ?? "application/zip" });
  }
}

export async function readZipTextEntries(file: Blob, wanted: (path: string) => boolean): Promise<Map<string, string>> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  // 找 End of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  const out = new Map<string, string>();
  if (eocd < 0) return out;
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = new TextDecoder().decode(buf.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted(name)) continue;
    const lNameLen = view.getUint16(localOffset + 26, true);
    const lExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    try {
      let data: Uint8Array;
      if (method === 0) data = comp;
      else if (method === 8) {
        const stream = new Blob([comp as BlobPart]).stream()
          .pipeThrough(new DecompressionStream("deflate-raw"));
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } else continue;
      out.set(name, new TextDecoder().decode(data));
    } catch { /* 跳过坏条目 */ }
  }
  return out;
}
