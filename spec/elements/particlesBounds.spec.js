import { Container, Texture } from "pixi.js";
import { describe, expect, it, vi } from "vitest";

import { createAnimationBus } from "../../src/plugins/animations/animationBus.js";
import { particlesPlugin } from "../../src/plugins/elements/particles/index.js";

const FRAME_MS = 1000 / 60;

const range = (min, max) => ({ min, max });

const directional = (direction, speed) => ({
  kind: "directional",
  direction,
  speed,
});

// Falling snow whose source spans the top of the area, 90 px of padding.
const createSnow = ({
  width = 1920,
  height = 1080,
  source = { x: -40, y: -36, width: width + 80, height: 24 },
  sourceKind = "rect",
  emission,
  movement,
  bounds,
  ...element
} = {}) => ({
  id: "snow",
  type: "particles",
  x: 0,
  y: 0,
  width,
  height,
  seed: 20260408,
  modules: {
    emission: {
      mode: "continuous",
      rate: 64,
      maxActive: 240,
      duration: "infinite",
      particleLifetime: range(8.5, 12),
      source: { kind: sourceKind, data: source },
      ...emission,
    },
    movement: {
      velocity: directional(range(86, 100), range(52, 92)),
      acceleration: { x: 4, y: 8 },
      maxSpeed: 120,
      ...movement,
    },
    appearance: { texture: "snowflake" },
    bounds: { mode: "recycle", source: "area", padding: 90, ...bounds },
  },
  ...element,
});

// Parse and mount the element the way a render does.
const mount = (state) => {
  const parent = new Container();
  particlesPlugin.add({
    app: {
      renderer: { generateTexture: () => Texture.WHITE },
      ticker: { add: vi.fn(), remove: vi.fn() },
    },
    parent,
    element: particlesPlugin.parse({ state }),
    animations: [],
    animationBus: createAnimationBus(),
    completionTracker: {
      getVersion: () => 1,
      track: vi.fn(),
      complete: vi.fn(),
    },
    renderContext: {},
    zIndex: 0,
  });
  return parent.getChildByLabel(state.id);
};

const listParticles = (container) => {
  const particles = [];
  let particle = container.emitter._activeFirst;
  while (particle) {
    particles.push(particle);
    particle = particle.next;
  }
  return particles;
};

const countInArea = (container, { width, height }) =>
  listParticles(container).filter(
    ({ x, y }) => x >= 0 && x <= width && y >= 0 && y <= height,
  ).length;

// Run the ticker and report the state once per second, the start included.
const play = (container, seconds, report) => {
  const reports = [report()];
  for (let second = 0; second < seconds; second++) {
    for (let frame = 0; frame < 60; frame++) {
      container.tickerCallback({ deltaMS: FRAME_MS });
    }
    reports.push(report());
  }
  return reports;
};

const playInArea = (state, seconds) => {
  const container = mount(state);
  return play(container, seconds, () => ({
    inArea: countInArea(container, state),
    active: container.emitter.particleCount,
  }));
};

const lowest = (reports, key) =>
  Math.min(...reports.map((report) => report[key]));
const highest = (reports, key) =>
  Math.max(...reports.map((report) => report[key]));

const still = { acceleration: { x: 0, y: 0 }, maxSpeed: 0 };

describe("particles from a source outside the recycle bounds", () => {
  const across = range(80, 140);

  it.each([
    [
      "snow far above the area",
      createSnow({
        source: { x: -218, y: -269, width: 2000, height: 24 },
        emission: { maxActive: 400, particleLifetime: range(10, 12) },
      }),
    ],
    [
      "rain above the area",
      createSnow({
        source: { x: -120, y: -300, width: 2160, height: 48 },
        emission: {
          rate: 220,
          maxActive: 180,
          particleLifetime: range(1.05, 1.35),
        },
        movement: {
          velocity: directional(range(100, 106), range(720, 980)),
          acceleration: { x: 24, y: 60 },
          maxSpeed: 1100,
        },
      }),
    ],
    [
      "a source to the left",
      createSnow({
        source: { x: -300, y: 0, width: 24, height: 1080 },
        movement: { velocity: directional(range(-5, 5), across), ...still },
      }),
    ],
    [
      "a source to the right",
      createSnow({
        source: { x: 2200, y: 0, width: 24, height: 1080 },
        movement: { velocity: directional(range(175, 185), across), ...still },
      }),
    ],
    [
      "a source below",
      createSnow({
        source: { x: 0, y: 1380, width: 1920, height: 24 },
        movement: { velocity: directional(range(-95, -85), across), ...still },
      }),
    ],
    [
      "a point source blown in by wind alone",
      createSnow({
        sourceKind: "point",
        source: { x: -300, y: 540 },
        movement: { acceleration: { x: 40, y: 0 }, maxSpeed: 0 },
      }),
    ],
    [
      "a radial source above, half of it moving away",
      createSnow({
        sourceKind: "circle",
        source: { x: 960, y: -300, radius: 40 },
        movement: {
          velocity: { kind: "radial", speed: range(80, 160) },
          ...still,
        },
      }),
    ],
    [
      "a portrait area",
      createSnow({
        width: 1080,
        height: 1920,
        source: { x: -40, y: -269, width: 1160, height: 24 },
      }),
    ],
    [
      "a 1024x768 area",
      createSnow({
        width: 1024,
        height: 768,
        source: { x: -40, y: -269, width: 1104, height: 24 },
      }),
    ],
    [
      "a small, scaled and mirrored element",
      createSnow({
        width: 400,
        height: 300,
        source: { x: 0, y: -200, width: 400, height: 24 },
        scaleX: -0.5,
        scaleY: 2,
      }),
    ],
    [
      "custom bounds",
      createSnow({
        source: { x: 0, y: -269, width: 1920, height: 24 },
        bounds: {
          source: "custom",
          padding: undefined,
          custom: { x: 0, y: 0, width: 1920, height: 1080 },
        },
      }),
    ],
  ])("keeps %s going for 60 seconds", (_name, state) => {
    const reports = playInArea(state, 60);
    const { maxActive } = state.modules.emission;

    // From the first frame on, without thinning out and coming back in waves.
    expect(lowest(reports, "inArea")).toBeGreaterThan(maxActive * 0.2);
    expect(highest(reports, "active")).toBeLessThanOrEqual(maxActive);
  });

  it("brings a burst in", () => {
    const state = createSnow({
      source: { x: 0, y: -269, width: 1920, height: 24 },
      emission: {
        mode: "burst",
        rate: undefined,
        maxActive: undefined,
        burstCount: 60,
      },
    });

    const reports = playInArea(state, 14);

    expect(reports[0]).toEqual({ inArea: 0, active: 60 });
    expect(highest(reports, "inArea")).toBeGreaterThan(50);
    expect(reports.at(-1).active).toBe(0);
  });

  it("ends when a timed emission has run its course", () => {
    const state = createSnow({
      source: { x: 0, y: -269, width: 1920, height: 24 },
      emission: { duration: 5 },
    });

    const reports = playInArea(state, 20);

    expect(reports[6].inArea).toBeGreaterThan(0);
    expect(reports.at(-1).active).toBe(0);
  });

  it("frees particles that never reach the bounds at once", () => {
    const movingAway = createSnow({
      source: { x: 0, y: -269, width: 1920, height: 24 },
      movement: { velocity: directional(-90, 60), ...still },
    });
    const tooFar = createSnow({
      source: { x: 0, y: -5000, width: 1920, height: 24 },
    });

    for (const state of [movingAway, tooFar]) {
      const reports = playInArea(state, 5).slice(1);
      expect(highest(reports, "active")).toBe(0);
    }
  });
});

describe("particles that leave the recycle bounds", () => {
  const createOne = (movement) =>
    createSnow({
      sourceKind: "point",
      source: { x: 960, y: 540 },
      emission: {
        mode: "burst",
        rate: undefined,
        maxActive: undefined,
        burstCount: 1,
        particleLifetime: 10,
      },
      movement: { maxSpeed: 0, ...movement },
    });
  const playY = (state, seconds) => {
    const container = mount(state);
    return play(container, seconds, () => listParticles(container)[0]?.y);
  };

  it("frees one that leaves, also when gravity would pull it back", () => {
    // Up through the top after 1.8 s. Without the bounds it would live for 10 s.
    for (const acceleration of [-10, 10, 100]) {
      const ys = playY(
        createOne({
          velocity: directional(-90, 400),
          acceleration: { x: 0, y: acceleration },
        }),
        9,
      );

      expect(ys[1]).toBeGreaterThan(0);
      expect(ys.slice(3)).toEqual(Array(7).fill(undefined));
    }
  });

  it("frees one that has crossed the area", () => {
    const ys = playY(
      createSnow({
        sourceKind: "point",
        source: { x: 960, y: -269 },
        emission: {
          mode: "burst",
          rate: undefined,
          maxActive: undefined,
          burstCount: 1,
          particleLifetime: 10,
        },
        movement: { velocity: directional(90, 400), ...still },
      }),
      5,
    );

    expect(ys[2]).toBeGreaterThan(400);
    expect(ys.slice(4)).toEqual([undefined, undefined]);
  });

  it("keeps a fountain steady that shoots out over the top", () => {
    const state = createSnow({
      source: { x: 960, y: 1000, width: 20, height: 10 },
      movement: {
        velocity: directional(range(-95, -85), range(700, 800)),
        acceleration: { x: 0, y: 200 },
        maxSpeed: 0,
      },
    });

    const reports = playInArea(state, 60).slice(3);

    expect(lowest(reports, "inArea")).toBeGreaterThan(
      highest(reports, "inArea") * 0.8,
    );
  });

  it("draws nothing outside the bounds past the far side in the first frame", () => {
    const state = createSnow({
      width: 400,
      height: 300,
      source: { x: 0, y: -200, width: 400, height: 24 },
      movement: { velocity: directional(90, range(200, 300)), ...still },
    });

    const particles = listParticles(mount(state));

    expect(particles.length).toBeGreaterThan(0);
    expect(particles.filter(({ y }) => y > 300 + 90)).toEqual([]);
  });

  it("allows for the speed limit when it judges a fast start", () => {
    // At 900 px/s it would be gone. Limited to 100 px/s it falls into the area.
    const state = createSnow({
      sourceKind: "point",
      source: { x: 960, y: -120 },
      emission: { maxActive: 40, rate: 4 },
      movement: {
        velocity: directional(-90, 900),
        acceleration: { x: 0, y: 60 },
        maxSpeed: 100,
      },
    });

    const reports = playInArea(state, 30);

    expect(lowest(reports, "inArea")).toBeGreaterThan(5);
  });
});
