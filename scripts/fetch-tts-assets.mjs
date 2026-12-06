/**
 * 安装内置语音模型（MeloTTS 中英混合，VITS）。
 *
 * 模型文件约 170MB，不纳入 Git；`manifest.json`（音色与路径）已入库，
 * 本脚本只负责把官方发布包解压到 `src-tauri/resources/models/tts/melo-zh-en`。
 *
 *   node scripts/fetch-tts-assets.mjs          # 缺失才下载
 *   node scripts/fetch-tts-assets.mjs --check  # 只检查
 *   node scripts/fetch-tts-assets.mjs --force  # 强制重下
 *
 * 下载后请确认包内文件名与 manifest.json 一致（model / tokens / lexicon /
 * dictDir / ruleFsts）；不一致时改 manifest，而不是改代码。
 */
import { execFileSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const TARGET_ROOT = resolve(ROOT, "src-tauri/resources/models/tts");
const TARGET = join(TARGET_ROOT, "melo-zh-en");
const MARKER = join(TARGET, ".tts-ok");

const PACKAGE = "vits-melo-tts-zh_en.tar.bz2";
const URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${PACKAGE}`;

const CHECK_ONLY = process.argv.includes("--check");
const FORCE = process.argv.includes("--force");

function ready() {
  return (
    existsSync(MARKER) &&
    existsSync(join(TARGET, "model.onnx")) &&
    existsSync(join(TARGET, "tokens.txt")) &&
    existsSync(join(TARGET, "lexicon.txt")) &&
    existsSync(join(TARGET, "dict"))
  );
}

function report(missing) {
  if (missing) {
    console.log("[tts] 模型未安装。运行 `npm run tts:assets` 下载，或手动解压到：");
    console.log(`[tts]   ${TARGET}`);
    console.log("[tts] 未安装时应用会自动使用系统语音。");
    return;
  }
  console.log(`[tts] 模型已就位：${TARGET}`);
}

async function download(url, dest) {
  // GitHub 直连偶尔握手失败，重试几次
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(url, { redirect: "follow" });
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`);
      }
      mkdirSync(dirname(dest), { recursive: true });
      await pipeline(Readable.fromWeb(response.body), createWriteStream(dest));
      return;
    } catch (error) {
      rmSync(dest, { force: true });
      if (attempt === 3) {
        throw new Error(`下载失败（${error instanceof Error ? error.message : String(error)}）：${url}`);
      }
      await new Promise((wait) => setTimeout(wait, 2000));
    }
  }
}

async function run() {
  if (ready() && !FORCE) {
    report(false);
    return;
  }

  if (CHECK_ONLY) {
    report(true);
    return;
  }

  const temp = join(TARGET_ROOT, ".download");
  mkdirSync(temp, { recursive: true });

  const archive = join(temp, PACKAGE);
  if (!existsSync(archive) || statSync(archive).size < 1024 * 1024) {
    console.log("[tts] 下载 MeloTTS 中英混合模型（约 170MB）…");
    await download(URL, archive);
  }

  console.log("[tts] 解压…");
  try {
    execFileSync("tar", ["-xjf", archive, "-C", temp], { stdio: "inherit" });
  } catch (error) {
    throw new Error(
      `解压失败：${error instanceof Error ? error.message : String(error)}\n` +
        `请手动解压并把 vits-melo-tts-zh_en 改名放到 ${TARGET}`,
    );
  }

  const extracted = readdirSync(temp, { withFileTypes: true }).find(
    (entry) => entry.isDirectory() && entry.name.startsWith("vits-melo-tts"),
  );
  if (!extracted) {
    throw new Error(`解压后没有找到模型目录（${basename(archive)}）`);
  }

  rmSync(TARGET, { recursive: true, force: true });
  try {
    renameSync(join(temp, extracted.name), TARGET);
  } catch {
    throw new Error(`无法移动模型目录，请手动把 ${join(temp, extracted.name)} 移到 ${TARGET}`);
  }

  await import("node:fs/promises").then(({ writeFile }) =>
    writeFile(MARKER, new Date().toISOString(), "utf8"),
  );

  rmSync(temp, { recursive: true, force: true });
  console.log(`[tts] 安装完成：${TARGET}`);
  console.log("[tts] 如文件名与 manifest.json 不一致，请修改 manifest 中的相对路径。");
}

run().catch((error) => {
  console.error(`[tts] ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
