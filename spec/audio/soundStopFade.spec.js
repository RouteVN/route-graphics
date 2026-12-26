import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SAMPLE_RATE = 48_000;

const createParam = (value) => {
  const param = {
    value,
    cancelScheduledValues: vi.fn(),
    setValueAtTime: vi.fn((next) => {
      param.value = next;
    }),
    linearRampToValueAtTime: vi.fn(),
  };
  return param;
};

const createContext = () => {
  const context = {
    currentTime: 10,
    sampleRate: SAMPLE_RATE,
    state: "running",
    destination: {},
    sources: [],
    resume: vi.fn(() => Promise.resolve()),
    createGain: () => ({
      gain: createParam(1),
      connect: vi.fn(),
      disconnect: vi.fn(),
    }),
    createBuffer: vi.fn((_channelCount, length, sampleRate) => {
      const samples = new Float32Array(length);
      return { duration: length / sampleRate, getChannelData: () => samples };
    }),
    createBufferSource: () => {
      const source = {
        loop: false,
        playbackRate: createParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      context.sources.push(source);
      return source;
    },
  };
  return context;
};

describe("direct sound stop fade", () => {
  let context;
  let stage;

  const play = (options = {}) => {
    stage.add({
      id: "typing",
      url: "blip",
      loop: true,
      stopFadeMs: 5,
      ...options,
    });
    stage.tick();
    return {
      source: context.sources.at(-1),
      instance: stage._inspect().sounds.get("direct:typing"),
    };
  };

  const expectFadedOut = ({ source, instance }, ramp) => {
    expect(ramp.connect).toHaveBeenCalledWith(instance.muteGainNode.gain);
    // No start time: the ramp must not depend on how late it is processed.
    expect(ramp.start).toHaveBeenCalledWith();
    expect(source.stop).toHaveBeenCalledTimes(1);
    expect(source.stop.mock.calls[0][0]).toBeGreaterThan(
      context.currentTime + 0.005,
    );
    expect(source.disconnect).not.toHaveBeenCalled();
  };

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    context = createContext();
    window.AudioContext = vi.fn(function AudioContextMock() {
      return context;
    });
    vi.doMock("../../src/AudioAsset.js", () => ({
      AudioAsset: { getAsset: () => ({ duration: 1 }) },
    }));
    const { createAudioStage } = await import("../../src/AudioStage.js");
    stage = createAudioStage();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.doUnmock("../../src/AudioAsset.js");
  });

  it("ramps a removed sound to silence and keeps it silent", () => {
    const sound = play();

    stage.remove("typing");

    const ramp = context.sources[1];
    expectFadedOut(sound, ramp);

    const samples = Array.from(ramp.buffer.getChannelData(0));
    const rampFrames = (5 / 1000) * SAMPLE_RATE;
    expect(samples[0]).toBeCloseTo(0);
    expect(samples[rampFrames / 2]).toBeCloseTo(-0.5);
    for (let frame = 1; frame < samples.length; frame++) {
      expect(Math.abs(samples[frame] - samples[frame - 1])).toBeLessThan(0.005);
    }
    expect(ramp.loop).toBe(true);
    expect(ramp.loopStart * SAMPLE_RATE).toBeCloseTo(rampFrames);
    expect(samples.slice(rampFrames)).toEqual([-1, -1]);
  });

  it("releases every node when the faded source has ended", () => {
    const { source, instance } = play();
    stage.remove("typing");
    const ramp = context.sources[1];

    // Timers may run before the audio thread has played the ramp.
    vi.runAllTimers();
    expect(source.disconnect).not.toHaveBeenCalled();

    source.onended();

    expect(ramp.stop).toHaveBeenCalled();
    expect(ramp.disconnect).toHaveBeenCalled();
    expect(source.disconnect).toHaveBeenCalled();
    expect(instance.gainNode.disconnect).toHaveBeenCalled();
    expect(instance.muteGainNode.disconnect).toHaveBeenCalled();
  });

  it("starts the next sound with the same id at once and at full level", () => {
    const previous = play();
    stage.remove("typing");
    const ramp = context.sources[1];
    const next = play();

    expectFadedOut(previous, ramp);
    expect(next.source).not.toBe(previous.source);
    expect(next.source.start).toHaveBeenCalledWith(context.currentTime, 0);
    expect(next.instance.gainNode.gain.value).toBe(1);
    expect(next.instance.muteGainNode.gain.value).toBe(1);

    previous.source.onended();

    expect(stage._inspect().sounds.get("direct:typing")).toBe(next.instance);
    expect(next.source.stop).not.toHaveBeenCalled();
  });

  it("fades a sound that is still finishing when its id is reused", () => {
    const previous = play();
    stage.finish("typing");
    previous.source.stop.mockClear();

    play();

    expectFadedOut(previous, context.sources[1]);
  });

  it("does not let a muted sound through the ramp", () => {
    play({ muted: true });

    stage.remove("typing");

    expect(context.sources[1].connect).not.toHaveBeenCalled();
  });

  it("stops at once when the audio context is not running", () => {
    const { source } = play();
    context.state = "suspended";

    stage.remove("typing");

    expect(context.createBuffer).not.toHaveBeenCalled();
    expect(source.stop).toHaveBeenCalledWith(context.currentTime);
    expect(source.disconnect).toHaveBeenCalled();
  });

  it("leaves sounds without a stop fade as they were", () => {
    const { source } = play({ stopFadeMs: undefined });

    stage.remove("typing");

    expect(context.createBuffer).not.toHaveBeenCalled();
    expect(source.stop).toHaveBeenCalledWith(context.currentTime);
    expect(source.disconnect).toHaveBeenCalled();
  });
});
