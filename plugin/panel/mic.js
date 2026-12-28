// Capture at AudioContext sample rate without writing temporary audio files.
// 每 1024 个采样（16 kHz 下约 64 ms）向页面发送一次，避免每 8 ms 就跨线程拷贝和唤醒页面。
const CHUNK = 1024
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(CHUNK)
    this.length = 0
  }
  process(inputs) {
    const input = inputs[0]?.[0]
    if (!input) return true
    for (let offset = 0; offset < input.length; ) {
      const take = Math.min(input.length - offset, CHUNK - this.length)
      this.buffer.set(input.subarray(offset, offset + take), this.length)
      this.length += take
      offset += take
      if (this.length === CHUNK) {
        this.port.postMessage(this.buffer)
        this.buffer = new Float32Array(CHUNK)
        this.length = 0
      }
    }
    return true
  }
}
registerProcessor('clinic-mic', Capture)
