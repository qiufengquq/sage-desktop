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

export interface SpeechLocalStatus {
  /** 内置离线模型是否就位 */
  available: boolean;
  /** 模型支持的语言 */
  cultures: string[];
}

export interface SpeechLocalTranscript {
  text: string;
  /** 模型判定出的语言（zh / en / ja / ko / yue / auto） */
  culture: string;
}
