import { locateSource } from '../edit/cuts.mjs';

export const monitorChannels = Object.freeze(['stereo', 'left', 'right']);

export class Player {
  #context;
  #active;
  #epoch = 0;
  #frame;
  #last;

  constructor(onPosition, onFinish, makeContext = () => new AudioContext()) {
    this.onPosition = onPosition;
    this.onFinish = onFinish;
    this.makeContext = makeContext;
  }

  get isPlaying() {
    return Boolean(this.#active);
  }

  // 当前播放到的成片毫秒，声道切换后用它从同一时刻继续。
  get positionMs() {
    return this.#last?.elapsed ?? 0;
  }

  stop() {
    this.#epoch += 1;
    cancelAnimationFrame(this.#frame);
    if (!this.#active) return;
    this.#active.onended = null;
    this.#active.stop();
    this.#active.disconnect();
    this.#active = null;
  }

  async play(audio, channel = 'stereo', offsetMs = 0) {
    this.stop();
    const epoch = this.#epoch;
    if (!monitorChannels.includes(channel)) throw new Error('请选择立体声、左声道或右声道。');
    const frameCount = audio.channels ? audio.channels[0].length : audio.samples.length;
    if (!frameCount) return false;
    try {
      const context = this.#context ??= this.makeContext();
      await context.resume();
      if (epoch !== this.#epoch) return false;
      if (context.state !== 'running') throw new Error('音频设备未就绪。');
      const channels = audio.channels ? [audio.channels[0], audio.channels[1]] : [audio.samples, audio.samples];
      const buffer = context.createBuffer(2, frameCount, audio.sampleRate);
      if (channel === 'left') {
        buffer.copyToChannel(channels[0], 0);
        buffer.copyToChannel(new Float32Array(frameCount), 1);
      } else if (channel === 'right') {
        buffer.copyToChannel(new Float32Array(frameCount), 0);
        buffer.copyToChannel(channels[1], 1);
      } else {
        buffer.copyToChannel(channels[0], 0);
        buffer.copyToChannel(channels[1], 1);
      }
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(context.destination);
      const startAt = Math.max(0, Math.min(offsetMs, audio.durationMs));
      const start = context.currentTime;
      source.onended = () => {
        if (epoch !== this.#epoch) return;
        cancelAnimationFrame(this.#frame);
        source.disconnect();
        this.#active = null;
        this.onFinish();
      };
      source.start(start, startAt / 1000);
      this.#active = source;
      this.#last = { elapsed: startAt };
      const tick = () => {
        if (epoch !== this.#epoch || !this.#active) return;
        const elapsed = Math.min(audio.durationMs, startAt + (context.currentTime - start) * 1000);
        this.#last = { elapsed };
        this.onPosition(elapsed, locateSource(audio.layout, elapsed));
        this.#frame = requestAnimationFrame(tick);
      };
      tick();
      return true;
    } catch (error) {
      if (epoch !== this.#epoch) return false;
      this.stop();
      throw error;
    }
  }
}
