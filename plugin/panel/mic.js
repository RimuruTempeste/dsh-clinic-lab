// Capture at AudioContext sample rate without writing temporary audio files.
class Capture extends AudioWorkletProcessor {
  process(inputs) {
    if (inputs[0]?.[0]) this.port.postMessage(inputs[0][0])
    return true
  }
}
registerProcessor('clinic-mic', Capture)
