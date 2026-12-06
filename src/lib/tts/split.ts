import type { SpeechSegment, TtsLang } from "@/types/tts";

/**
 * 朗读前的文本处理：清洗、切句、按语言分段。
 *
 * 这三个函数决定了"读得顺不顺"：
 * - 清洗去掉 markdown / 链接 / 代码块，否则会把星号和反引号读出来；
 * - 切句让首句先出声，长文本可以边生成边朗读；
 * - 分段把中文讲解与英文例句分给两个模型，避免中英混读生硬。
 */

const CJK = /[\u{4e00}-\u{9fff}]/u;
const CJK_OR_PUNCT = /[\u{3000}-\u{303f}\u{ff00}-\u{ffef}]/u;
const WORD = /[A-Za-z0-9]/;

/** 去掉不会朗读的排版符号，保留可读文本 */
export function cleanSpeech(text: string): string {
  const value = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}#{1,6}\s*/gm, "")
    .replace(/[*_~>#|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return value.replace(/([，。！？；：,.!?;:])\1+/g, "$1");
}

function splitLong(sentence: string, maxChars: number): string[] {
  if (sentence.length <= maxChars) return [sentence];

  const parts = sentence.split(/(?<=[，,、；;])\s*/);
  const out: string[] = [];
  let buffer = "";

  for (const part of parts) {
    const piece = part.trim();
    if (!piece) continue;
    if (buffer && buffer.length + piece.length > maxChars) {
      out.push(buffer);
      buffer = piece;
    } else {
      buffer = buffer ? `${buffer} ${piece}` : piece;
    }
  }
  if (buffer) out.push(buffer);

  return out.flatMap((item) => {
    if (item.length <= maxChars) return [item];
    const chunks: string[] = [];
    for (let index = 0; index < item.length; index += maxChars) {
      chunks.push(item.slice(index, index + maxChars));
    }
    return chunks;
  });
}

/** 按句末标点切句；过短碎片并入相邻句 */
export function splitSentences(text: string, maxChars = 120): string[] {
  const cleaned = cleanSpeech(text);
  if (!cleaned) return [];

  const raw = cleaned.split(/(?<=[。！？；!?;])\s*|(?<=[.．])\s+(?=[A-Za-z0-9"“（(])/);
  const sentences: string[] = [];
  const endsSentence = /[。！？；!?;.．]\s*$/;

  for (const part of raw) {
    const piece = part.trim();
    if (!piece) continue;
    const last = sentences[sentences.length - 1];
    // 只把"没有说完"的残片接回上一句；完整短句保持独立，避免把两句话黏在一起
    if (last && !endsSentence.test(last) && last.length + piece.length <= maxChars) {
      sentences[sentences.length - 1] = `${last} ${piece}`;
    } else {
      sentences.push(piece);
    }
  }

  return sentences.flatMap((sentence) => splitLong(sentence, maxChars));
}

/**
 * 按语言切段：CJK 连续块走中文模型，其余走英文模型。
 * 标点与空白跟随当前块，避免产生只有标点的碎片。
 */
export function splitByLanguage(text: string): SpeechSegment[] {
  const segments: SpeechSegment[] = [];
  let buffer = "";
  let lang: TtsLang | null = null;

  const flush = () => {
    const value = buffer.trim();
    if (value) segments.push({ text: value, lang: lang ?? "en" });
    buffer = "";
  };

  for (const char of text) {
    const isZh = CJK.test(char);
    const isWord = WORD.test(char);

    if (!isZh && !isWord && !CJK_OR_PUNCT.test(char)) {
      // 空白与普通标点跟随当前语言
      buffer += char;
      continue;
    }

    const next: TtsLang = isZh ? "zh" : "en";
    if (lang && lang !== next) flush();
    lang = next;
    buffer += char;
  }
  flush();

  // 单字符碎片并入相邻段，避免模型对着一个字母说话
  return segments.reduce<SpeechSegment[]>((acc, segment) => {
    const last = acc[acc.length - 1];
    if (last && segment.text.length <= 2) {
      last.text = `${last.text}${segment.text}`;
      return acc;
    }
    acc.push(segment);
    return acc;
  }, []);
}

/** 文本中是否含中文：用于选默认音色与决定 lang */
export function hasCjk(text: string): boolean {
  return CJK.test(text);
}

/** 给系统语音用的语言标签 */
export function langTagOf(text: string): string {
  return hasCjk(text) ? "zh-CN" : "en-US";
}
