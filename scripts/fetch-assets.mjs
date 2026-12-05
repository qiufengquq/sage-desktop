/**
 * 首次构建资产自举：语音模型（SenseVoice 整段 + 流式 Zipformer）与 libclang。
 *
 * 这些二进制资产体积大（模型合计 ~440MB、libclang ~80–100MB），不纳入 Git；
 * `npm run tauri:dev` / `npm run tauri:build` 会先调用本脚本补齐缺失文件。
 *
 *   node scripts/fetch-assets.mjs          # 缺失才下载，已存在且大小正确则跳过
 *   node scripts/fetch-assets.mjs --check  # 只校验（含 SHA-256），不下载
 *   node scripts/fetch-assets.mjs --force  # 强制重新下载
 *
 * 下载失败会给出可手动下载的 URL；校验不通过的文件不会被写入目标位置。
 */
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { inflateRawSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");

const HF_BASE = "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main";
/** 流式双语 Zipformer：说话过程中出字，松开后仍由 SenseVoice 复核 */
const HF_STREAM_BASE = "https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-bilingual-zh-en-2023-02-20/resolve/main";
const NUGET_BASE = "https://api.nuget.org/v3-flatcontainer/libclang.runtime.win-x64/18.1.3";

/** 仓库里已经存在的 libclang 也可能是官方 18.1.1，二者都接受 */
const LIBCLANG_ACCEPTED = new Set([
  "655accc6a43a057dd91c4eded19885250801c25a6ba83dc252e41efea0f5fe8a", // NuGet 18.1.3
  "b13ec96d9a036d6c6c36dd09e00415ead7acc7fcfd40e721bf33ea86b3490f9d", // 本地 18.1.1
]);

const ASSETS = [
  {
    name: "SenseVoice 模型",
    url: `${HF_BASE}/model.int8.onnx`,
    dest: resolve(ROOT, "src-tauri/resources/models/sense-voice/model.int8.onnx"),
    size: 239233841,
    sha256: "c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51",
  },
  {
    name: "SenseVoice 词表",
    url: `${HF_BASE}/tokens.txt`,
    dest: resolve(ROOT, "src-tauri/resources/models/sense-voice/tokens.txt"),
    size: 315894,
    sha256: "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
  },
  {
    name: "流式编码器",
    url: `${HF_STREAM_BASE}/encoder-epoch-99-avg-1.int8.onnx`,
    dest: resolve(ROOT, "src-tauri/resources/models/streaming-zipformer-zh-en/encoder-epoch-99-avg-1.int8.onnx"),
    size: 181895032,
    sha256: "8fa764187a261844f859d7143ebaa563af5d10adfece4c18a8f414c88cba2a9b",
  },
  {
    name: "流式解码器",
    url: `${HF_STREAM_BASE}/decoder-epoch-99-avg-1.onnx`,
    dest: resolve(ROOT, "src-tauri/resources/models/streaming-zipformer-zh-en/decoder-epoch-99-avg-1.onnx"),
    size: 13876452,
    sha256: "2e3b5ec371f8899ee6acd829fd753ba45772df57a91bdf37cde3136354e7db7d",
  },
  {
    name: "流式连接器",
    url: `${HF_STREAM_BASE}/joiner-epoch-99-avg-1.int8.onnx`,
    dest: resolve(ROOT, "src-tauri/resources/models/streaming-zipformer-zh-en/joiner-epoch-99-avg-1.int8.onnx"),
    size: 3228404,
    sha256: "1ed689c5ed19dbaa725d9d191bb4822b5f4855a39e1ffd28cbc1f340d25b2ee0",
  },
  {
    name: "流式词表",
    url: `${HF_STREAM_BASE}/tokens.txt`,
    dest: resolve(ROOT, "src-tauri/resources/models/streaming-zipformer-zh-en/tokens.txt"),
    size: 56317,
    sha256: "a8e0e4ec53810e433789b54a5c0134a7eaa2ffca595a6334d54c00da858841d3",
  },
  {
    name: "流式 BPE 词表（热词）",
    url: `${HF_STREAM_BASE}/bpe.vocab`,
    dest: resolve(ROOT, "src-tauri/resources/models/streaming-zipformer-zh-en/bpe.vocab"),
    size: 12564,
    sha256: "d0b642f3a2eacd5fadefdeff9e0e1358cab729647cbb7fe58cf738e1f7407029",
  },
  {
    name: "libclang（bindgen 依赖）",
    url: `${NUGET_BASE}/libclang.runtime.win-x64.18.1.3.nupkg`,
    archive: {
      size: 33863304,
      sha256: "edc09da074e4b6f739db7598a27d7515090abde4e4c93c2308d433cef6f50fab",
      entry: "runtimes/win-x64/native/libclang.dll",
    },
    dest: resolve(ROOT, "build-tools/libclang/libclang.dll"),
    size: 100703008,
    sha256: "655accc6a43a057dd91c4eded19885250801c25a6ba83dc252e41efea0f5fe8a",
    accepted: LIBCLANG_ACCEPTED,
    acceptedSizes: [100703008, 83988992],
  },
];

const CHECK_ONLY = process.argv.includes("--check");
const FORCE = process.argv.includes("--force");
/** 仅处理匹配的资产，便于单独重下某个文件（--only=libclang） */
const ONLY = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length);
const SELECTED = ONLY
  ? ASSETS.filter((asset) => asset.name.includes(ONLY) || asset.dest.includes(ONLY))
  : ASSETS;

function human(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function hashFile(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

async function download(url, target, expectedSize) {
  mkdirSync(dirname(target), { recursive: true });
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`);
  }

  const total = Number(response.headers.get("content-length")) || expectedSize || 0;
  let received = 0;
  let nextMark = 0.1;
  const source = Readable.fromWeb(response.body);
  source.on("data", (chunk) => {
    received += chunk.length;
    if (total > 0) {
      const ratio = received / total;
      if (ratio >= nextMark) {
        console.log(`    已下载 ${Math.min(100, Math.round(ratio * 100))}%`);
        nextMark += 0.1;
      }
    }
  });

  await pipeline(source, createWriteStream(target));
  return received;
}

/** 最小 ZIP 读取：只取 nupkg 里已知的一个 entry，避免引入额外依赖 */
function readZipEntry(zipPath, wantedEntry) {
  const buffer = readFileSync(zipPath);
  const eocd = findSignature(buffer, 0x06054b50, buffer.length - 22, 65_557);
  if (eocd < 0) throw new Error("无法解析 nupkg：找不到目录结尾");

  const count = buffer.readUInt16LE(eocd + 10);
  let cursor = buffer.readUInt32LE(eocd + 16);

  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(cursor) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const name = buffer.toString("utf8", cursor + 46, cursor + 46 + nameLength);

    if (name.replace(/\\/g, "/").endsWith(wantedEntry)) {
      const localNameLength = buffer.readUInt16LE(localOffset + 26);
      const localExtraLength = buffer.readUInt16LE(localOffset + 28);
      const start = localOffset + 30 + localNameLength + localExtraLength;
      const data = buffer.subarray(start, start + compressedSize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data);
      throw new Error(`不支持的压缩方式：${method}`);
    }

    cursor += 46 + nameLength + extraLength + commentLength;
  }

  throw new Error(`nupkg 中找不到 ${wantedEntry}`);
}

function findSignature(buffer, signature, start, length) {
  for (let index = start; index >= start - length && index >= 0; index -= 1) {
    if (index + 4 <= buffer.length && buffer.readUInt32LE(index) === signature) return index;
  }
  return -1;
}

async function verifyFile(path, asset) {
  const stat = statSync(path);
  const sizes = asset.acceptedSizes ?? [asset.size];
  if (asset.size && !sizes.includes(stat.size)) {
    return {
      ok: false,
      reason: `大小不符（${human(stat.size)}，期望 ${asset.acceptedSizes ? asset.acceptedSizes.map(human).join(" / ") : human(asset.size)}）`,
    };
  }
  const digest = await hashFile(path);
  const accepted = asset.accepted ?? new Set([asset.sha256]);
  if (!accepted.has(digest.toLowerCase())) {
    return { ok: false, reason: `SHA-256 不符（${digest.slice(0, 12)}…）` };
  }
  return { ok: true };
}

function manualHint(asset) {
  console.error(`    手动下载：${asset.url}`);
  if (asset.archive) {
    console.error(`    解压出 ${asset.archive.entry} 后放到：${asset.dest}`);
  } else {
    console.error(`    保存到：${asset.dest}`);
  }
}

async function ensureAsset(asset) {
  const exists = existsSync(asset.dest);

  if (CHECK_ONLY) {
    if (!exists) {
      console.error(`[assets] 缺失：${asset.name} → ${asset.dest}`);
      manualHint(asset);
      return false;
    }
    const result = await verifyFile(asset.dest, asset);
    if (!result.ok) {
      console.error(`[assets] 校验失败：${asset.name}，${result.reason}`);
      manualHint(asset);
      return false;
    }
    console.log(`[assets] 通过：${asset.name}`);
    return true;
  }

  if (exists && !FORCE) {
    const stat = statSync(asset.dest);
    const sizes = asset.acceptedSizes ?? [asset.size];
    if (!asset.size || sizes.includes(stat.size)) {
      console.log(`[assets] 已就位：${asset.name}`);
      return true;
    }
    console.warn(`[assets] 大小不符，重新下载：${asset.name}`);
  }

  const temp = `${asset.dest}.download`;
  const archivePath = asset.archive ? `${asset.dest}.nupkg` : null;
  try {
    mkdirSync(dirname(asset.dest), { recursive: true });
    if (asset.archive) {
      console.log(`[assets] 下载 ${asset.name}（${human(asset.archive.size)}）…`);
      await download(asset.url, archivePath, asset.archive.size);
      const archiveDigest = await hashFile(archivePath);
      if (archiveDigest !== asset.archive.sha256) {
        throw new Error(`压缩包校验失败（${archiveDigest.slice(0, 12)}…）`);
      }
      writeFileSync(temp, readZipEntry(archivePath, asset.archive.entry));
    } else {
      console.log(`[assets] 下载 ${asset.name}（${human(asset.size)}）…`);
      await download(asset.url, temp, asset.size);
    }

    const result = await verifyFile(temp, asset);
    if (!result.ok) throw new Error(result.reason);
    renameSync(temp, asset.dest);
    console.log(`[assets] 完成：${asset.name}`);
    return true;
  } catch (error) {
    console.error(`[assets] 失败：${asset.name} — ${error.message}`);
    manualHint(asset);
    return false;
  } finally {
    for (const path of [temp, archivePath]) {
      if (path && existsSync(path)) {
        try {
          unlinkSync(path);
        } catch {
          // 清理失败不影响结果
        }
      }
    }
  }
}

async function main() {
  let ok = true;
  for (const asset of SELECTED) {
    ok = (await ensureAsset(asset)) && ok;
  }

  if (!ok) {
    console.error(CHECK_ONLY ? "[assets] 校验未通过" : "[assets] 资产准备失败，构建无法继续");
    process.exit(1);
  }

  console.log(CHECK_ONLY ? "[assets] 全部通过" : "[assets] 构建资产已就绪");
}

const IS_MAIN = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (IS_MAIN) {
  await main();
}

export { readZipEntry };
