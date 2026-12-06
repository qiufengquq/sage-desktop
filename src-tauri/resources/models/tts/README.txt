内置离线语音模型（MeloTTS 中英混合，VITS）

本目录只提交清单，不提交模型文件：
    manifest.json   音色清单（名称、描述、pair、speakerId）与模型包路径，入库
    melo-zh-en/     模型本体（约 170MB），不入库
    kokoro/         旧版 Kokoro 双语模型（保留兼容，默认不再使用）

安装（构建机本地执行一次）：

    npm run tts:assets

或手动把官方包 vits-melo-tts-zh_en 解压到 melo-zh-en/，确认包含：
    model.onnx
    tokens.txt
    lexicon.txt（词级发音词典，多音字按词消歧）
    dict/（jieba 词典）
    date.fst / number.fst / phone.fst / new_heteronym.fst（文本规范化）

如果实际文件名不同，请修改 manifest.json 里的相对路径，不要改代码。

manifest.json 的 packages[].kind 决定用哪套 C API：
    vits    → MeloTTS / VITS，需要 lexicon + dictDir，可带 ruleFsts
    kokoro  → Kokoro 多语言，需要 voices.bin + espeak-ng-data + 逗号分隔的 lexicon

未安装时应用自动使用系统语音，不会报错。
注意：Git 不会带上模型，干净 clone 后必须执行一次安装再打包。
