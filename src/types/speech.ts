/**
 * 语音输入类型（对应 Rust `models/speech.rs`）。
 *
 * 识别流程：引擎给出原始文本 → 后端用本地发音词库 + 当前上下文纠错。
 * 词库来源只有 vocabulary，不会出现题库外的词。
 */

export interface SpeechMatch {
  /** 识别引擎给出的原词 */
  token: string;
  /** 词库中匹配到的词/短语 */
  term: string;
  entityId: string;
  /** 0–1，含上下文加权 */
  score: number;
  /** 是否来自当前页面/练习草案的上下文 */
  inContext: boolean;
}

export interface SpeechRecognition {
  correctedText: string;
  matches: SpeechMatch[];
  /** 当前本地发音词库规模 */
  lexiconSize: number;
}

export interface SpeechTranscription {
  text: string;
  providerId: string;
  model: string;
}

export interface SpeechLocalStatus {
  /** 是否安装了 en-US 的本地语音识别器 */
  available: boolean;
  /** 本机已安装的识别器语言 */
  cultures: string[];
}

export interface SpeechLocalTranscript {
  text: string;
  /** 本次实际使用的识别器语言（如 zh-CN / en-US） */
  culture: string;
}

export interface SpeechTranscribeInput {
  providerId?: string;
  model?: string;
  /** audio/webm、audio/wav、audio/mp4 ... */
  mime: string;
  audioBase64: string;
}
