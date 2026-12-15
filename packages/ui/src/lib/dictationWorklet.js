// The microphone's samples, in the audio thread, handed to the page (DictateButton.tsx) as they come (128 a call).
class Tap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0]?.[0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor("dictation-tap", Tap);
