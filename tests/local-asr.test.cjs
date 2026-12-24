'use strict'
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path')
const { buildRecognizerConfig } = require('../plugin/lib/asr.cjs')
const { validate } = require('../plugin/lib/qwen-provider.cjs')

test('多种 sherpa-onnx 离线模型按字段生成实际识别配置', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-asr-'))
  try {
    for (const name of ['model.int8.onnx', 'tokens.txt', 'encoder.onnx', 'decoder.onnx', 'joiner.onnx'])
      fs.writeFileSync(path.join(root, name), 'fixture')
    const sense = buildRecognizerConfig({
      modelType: 'sensevoice',
      modelDir: root,
      modelFile: 'model.int8.onnx',
      tokensFile: 'tokens.txt',
      language: 'auto',
      threads: 4,
      provider: 'cpu',
      useInverseTextNormalization: true,
    })
    assert.equal(sense.modelConfig.senseVoice.language, 'auto')
    assert.equal(sense.modelConfig.senseVoice.useInverseTextNormalization, 1)
    assert.equal(sense.modelConfig.numThreads, 4)
    const whisper = buildRecognizerConfig({
      modelType: 'whisper',
      modelDir: root,
      encoderFile: 'encoder.onnx',
      decoderFile: 'decoder.onnx',
      language: 'zh',
      task: 'transcribe',
      tailPaddings: 1000,
      threads: 2,
    })
    assert.equal(whisper.modelConfig.whisper.decoder, path.join(root, 'decoder.onnx'))
    assert.equal(whisper.modelConfig.whisper.tailPaddings, 1000)
    const transducer = buildRecognizerConfig({
      modelType: 'transducer',
      modelDir: root,
      encoderFile: 'encoder.onnx',
      decoderFile: 'decoder.onnx',
      joinerFile: 'joiner.onnx',
      tokensFile: 'tokens.txt',
      provider: 'cuda',
    })
    assert.equal(transducer.modelConfig.transducer.joiner, path.join(root, 'joiner.onnx'))
    assert.equal(transducer.modelConfig.provider, 'cuda')
    assert.throws(
      () => buildRecognizerConfig({ modelType: 'paraformer', modelDir: root, modelFile: 'missing.onnx' }),
      /模型文件不存在/,
    )
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('Qwen3-ASR 档案检查模型目录与专用 Python 解释器', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clinic-qwen-'))
  try {
    const python = path.join(root, 'python.exe'),
      model = path.join(root, 'model')
    fs.mkdirSync(model)
    fs.writeFileSync(python, 'fixture')
    fs.writeFileSync(path.join(model, 'config.json'), '{}')
    fs.writeFileSync(path.join(model, 'model.safetensors'), 'fixture')
    validate({ pythonPath: python, modelDir: model })
    assert.throws(() => validate({ pythonPath: python, modelDir: root }), /config.json/)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
