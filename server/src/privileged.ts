// 宿主侧函数：直接从本空间的 blob 存储里读文件字节。
//
// 为什么需要它：ctx.blobs 只有 put/getUrl/delete/head/list，没有读字节的
// 接口；getUrl 返回的是给浏览器用的相对地址（./blobs/...），在服务端
// fetch() 里是无效地址（"fetch() URL is invalid"），之前 exportMaterialBase64
// 和生成时看范例图都栽在这里。这里按存储的实际布局读：
// <spaceDir>/blobs/index.sqlite 记录 key -> object_id，字节在
// <spaceDir>/blobs/objects/<object_id 前两位>/<object_id>（旧文件无
// object_id 时在 objects/<key>）。构建/审计的隔离数据工作区在
// <spaceDir>/.space-build/data-workspaces/<会话>/blobs 下，一并查找，
// 以索引里查得到这个 key 的那个为准。
import { definePrivilegedContracts, definePrivilegedHandlers, z } from "@hatch/space-sdk";
import { Database } from "bun:sqlite";
import { readFile, readdir, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";

export const contracts = definePrivilegedContracts({
  readBlobBase64: {
    request: z.object({
      spaceDir: z.string().min(1).max(1000),
      slug: z.string().min(1).max(200),
      blobKey: z.string().min(1).max(1000),
    }),
    response: z.object({
      dataBase64: z.string(),
      contentType: z.string(),
    }),
    timeoutMs: 60_000,
  },
});

type BlobRow = { object_id: string | null; content_type: string };

async function candidateBlobsDirs(spaceDir: string, slug: string): Promise<string[]> {
  const roots = [spaceDir];
  const home = process.env.HOME;
  if (home && /^[a-z0-9][a-z0-9-]*$/.test(slug)) {
    roots.push(join(home, "workspace", "ts-spaces", slug));
  }
  const dirs: string[] = [];
  for (const root of roots) {
    dirs.push(join(root, "blobs"));
    const workspaces = join(root, ".space-build", "data-workspaces");
    try {
      const sessions = await readdir(workspaces);
      const withTime = await Promise.all(sessions.map(async (s) => {
        const dir = join(workspaces, s, "blobs");
        const mtime = await stat(join(dir, "index.sqlite"))
          .then((st) => st.mtimeMs).catch(() => 0);
        return { dir, mtime };
      }));
      // 最近的隔离工作区优先
      dirs.push(...withTime.filter((x) => x.mtime > 0)
        .sort((a, b) => b.mtime - a.mtime).map((x) => x.dir));
    } catch { /* 没有隔离工作区就只看正式存储 */ }
  }
  return [...new Set(dirs)];
}

function lookup(blobsDir: string, blobKey: string): BlobRow | null {
  let db: Database;
  try {
    db = new Database(join(blobsDir, "index.sqlite"), { readonly: true });
  } catch {
    return null;
  }
  try {
    return db.query("SELECT object_id, content_type FROM blobs WHERE key = ?")
      .get(blobKey) as BlobRow | null;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

export const handlers = definePrivilegedHandlers(contracts, {
  async readBlobBase64({ spaceDir, slug, blobKey }) {
    if (blobKey.includes("..") || blobKey.startsWith("/") || blobKey.includes("\0")) {
      throw new Error("素材不存在");
    }
    for (const blobsDir of await candidateBlobsDirs(spaceDir, slug)) {
      const row = lookup(blobsDir, blobKey);
      if (!row) continue;
      const objectId = row.object_id ?? "";
      const filePath = /^[0-9a-f]{16,}$/i.test(objectId)
        ? join(blobsDir, "objects", objectId.slice(0, 2), objectId)
        : join(blobsDir, "objects", blobKey);
      // 旧布局用 key 拼路径时，确保没有跑出 objects 目录
      const objectsDir = resolve(blobsDir, "objects");
      if (!resolve(filePath).startsWith(objectsDir + sep)) continue;
      try {
        const bytes = await readFile(filePath);
        return {
          dataBase64: Buffer.from(bytes).toString("base64"),
          contentType: row.content_type || "application/octet-stream",
        };
      } catch { /* 这个工作区的索引有记录但文件不在，继续找下一个 */ }
    }
    throw new Error("素材文件没找到");
  },
});
