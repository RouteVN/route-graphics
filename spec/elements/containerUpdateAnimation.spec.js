import { Cache, Container, Texture, TextureSource } from "pixi.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAnimationBus } from "../../src/plugins/animations/animationBus.js";
import { buildAnimationContinuityPlan } from "../../src/plugins/animations/planAnimations.js";
import { containerPlugin } from "../../src/plugins/elements/container/index.js";
import { parseElements } from "../../src/plugins/elements/parseElements.js";
import { createParserPlugin } from "../../src/plugins/elements/parserPlugin.js";
import { rectPlugin } from "../../src/plugins/elements/rect/index.js";
import { renderElements } from "../../src/plugins/elements/renderElements.js";
import { spritePlugin } from "../../src/plugins/elements/sprite/index.js";
import { textPlugin } from "../../src/plugins/elements/text/index.js";
import { textRevealingPlugin } from "../../src/plugins/elements/text-revealing/index.js";
import { createCompletionTracker } from "../../src/util/completionTracker.js";
import { hitTestElementBounds } from "../../src/util/hitTestElementBounds.js";
import { normalizeAnimations } from "../../src/util/normalizeAnimations.js";

const elementPlugins = [
  containerPlugin,
  rectPlugin,
  spritePlugin,
  textPlugin,
  textRevealingPlugin,
];
const parserPlugins = elementPlugins.map(({ type, parse }) =>
  createParserPlugin({ type, parse }),
);
// Lets asynchronous element updates finish.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// Renders states the way RouteGraphics.renderInternal does: one animation bus
// and completion tracker, a reservation for the render itself, and every
// animation the render does not continue cancelled before elements update.
const createRenderer = () => {
  const renderCompletes = [];
  const completionTracker = createCompletionTracker((eventName, payload) => {
    if (eventName === "renderComplete") renderCompletes.push(payload);
  });
  const animationBus = createAnimationBus();
  const stage = new Container();
  const events = [];
  let state = { elements: [], animations: [] };
  let renderController;

  const render = ({ id, elements, animations = [] }) => {
    const nextState = {
      id,
      elements: parseElements({ JSONObject: elements, parserPlugins }),
      animations: normalizeAnimations(animations),
    };
    const continuityPlan = buildAnimationContinuityPlan({
      prevState: state,
      nextState,
      activeAnimations: animationBus.getContinuableAnimations(),
    });

    renderController?.abort();
    renderController = new AbortController();
    completionTracker.reset(id);
    const version = completionTracker.getVersion();
    completionTracker.track(version);
    animationBus.cancelAllExcept(continuityPlan.continuedAnimationIds);

    const operation = renderElements({
      app: { audioStage: { add: () => {} } },
      parent: stage,
      prevComputedTree: state.elements,
      nextComputedTree: nextState.elements,
      animations: nextState.animations,
      elementPlugins,
      animationBus,
      completionTracker,
      eventHandler: (name, payload) => events.push([name, payload]),
      signal: renderController.signal,
    });
    animationBus.flush();
    state = nextState;
    const finish = () => {
      animationBus.flush();
      completionTracker.complete(version);
    };
    if (operation) operation.then(finish);
    else finish();
    completionTracker.completeIfEmpty();
  };

  return {
    animationBus,
    events,
    render,
    renderCompletes,
    stage,
    find: (id) => stage.getChildByLabel(id, true),
    hitIds: (x, y) =>
      hitTestElementBounds({ stage, elements: state.elements, x, y }).map(
        (hit) => hit.path.at(-1).id,
      ),
  };
};

const linear = (value, duration = 1000) => ({
  duration,
  value,
  easing: "linear",
});
const updateOf = (targetId, tween, overrides = {}) => ({
  id: `${targetId}-update`,
  targetId,
  type: "update",
  tween,
  ...overrides,
});
const timelineOf = (targetId, targets, steps) => ({
  id: `${targetId}-timeline`,
  targetId,
  type: "update",
  gsap: { profile: "portable-v1", targets, steps },
});
const fadeIn = {
  alpha: { initialValue: 0, keyframes: [linear(1)] },
};
const rect = (id, x, y, width, height, overrides = {}) => ({
  id,
  type: "rect",
  x,
  y,
  width,
  height,
  fill: "#FFFFFF",
  ...overrides,
});
const box = (overrides = {}) => ({
  id: "box",
  type: "container",
  x: 100,
  y: 100,
  ...overrides,
});
const childLabels = (container) =>
  [...container.children]
    .sort((left, right) => left.zIndex - right.zIndex)
    .map(({ label }) => label);

describe("container update animations", () => {
  const textures = {};
  beforeAll(() => {
    for (const [name, width, height] of [
      ["pose-a", 100, 200],
      ["pose-b", 200, 300],
    ]) {
      textures[name] = new Texture({
        source: new TextureSource({ width, height }),
      });
      Cache.set(name, textures[name]);
    }
  });
  afterAll(() => {
    for (const name of Object.keys(textures)) Cache.remove(name);
  });

  // A character: a container anchored at its feet, around one sprite.
  const character = (pose, overrides = {}) => ({
    id: "character",
    type: "container",
    x: 640,
    y: 700,
    anchorX: 0.5,
    anchorY: 1,
    children: [
      {
        id: "character-body",
        type: "sprite",
        src: pose,
        x: 0,
        y: 0,
        width: textures[pose].width,
        height: textures[pose].height,
      },
    ],
    ...overrides,
  });

  describe("own properties and content", () => {
    it("fades in the next sprite, not the previous one", () => {
      const renderer = createRenderer();
      renderer.render({ id: "a", elements: [character("pose-a")] });
      renderer.render({
        id: "b",
        elements: [character("pose-b")],
        animations: [updateOf("character", fadeIn)],
      });

      const body = renderer.find("character-body");
      const container = renderer.find("character");
      const feet = { x: 540, y: 400, width: 200, height: 300 };

      for (const [elapsed, alpha] of [
        [0, 0],
        [500, 0.5],
        [499, 0.999],
        [1, 1],
      ]) {
        renderer.animationBus.tick(elapsed);
        expect(renderer.find("character-body")).toBe(body);
        expect(body.texture).toBe(textures["pose-b"]);
        expect(container.alpha).toBeCloseTo(alpha);
        // The new size stays anchored at the feet.
        expect(body.getBounds()).toMatchObject(feet);
      }

      expect(renderer.renderCompletes).toEqual([
        { id: "a", aborted: false },
        { id: "b", aborted: false },
      ]);
    });

    it("starts from the values on screen and ends on the next ones", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: [character("pose-a", { alpha: 0.5, rotation: 90 })],
      });
      renderer.render({
        id: "b",
        elements: [
          character("pose-b", { x: 840, y: 600, alpha: 0.8, rotation: 0 }),
        ],
        animations: [
          updateOf("character", { x: { auto: { duration: 1000 } } }),
        ],
      });

      const container = renderer.find("character");
      const body = renderer.find("character-body");
      const values = () => ({
        x: container.x,
        y: container.y,
        alpha: container.alpha,
        angle: Math.round(container.angle),
      });

      expect(body.texture).toBe(textures["pose-b"]);
      expect(values()).toEqual({ x: 640, y: 700, alpha: 0.5, angle: 90 });

      renderer.animationBus.tick(500);
      expect(values()).toEqual({ x: 740, y: 700, alpha: 0.5, angle: 90 });

      // Properties the animation leaves out change when it ends, as on other
      // elements.
      renderer.animationBus.tick(500);
      expect(values()).toEqual({ x: 840, y: 600, alpha: 0.8, angle: 0 });
    });

    it.each([
      [
        "leaves out",
        updateOf("character", { alpha: { keyframes: [linear(1)] } }),
        1,
      ],
      [
        "tweens",
        updateOf("character", {
          scaleX: { auto: { duration: 1000 } },
          scaleY: { auto: { duration: 1000 } },
        }),
        1.5,
      ],
    ])(
      "starts from the scale on screen when the animation %s the scale",
      (_name, animation, midScale) => {
        const scaled = (pose, scale) =>
          character(pose, { scaleX: scale, scaleY: scale });
        const renderer = createRenderer();
        renderer.render({ id: "a", elements: [scaled("pose-a", 1)] });
        renderer.render({
          id: "b",
          elements: [scaled("pose-b", 2)],
          animations: [animation],
        });
        const body = renderer.find("character-body");
        const feetBounds = (scale) => ({
          x: 640 - 100 * scale,
          y: 700 - 300 * scale,
          width: 200 * scale,
          height: 300 * scale,
        });

        expect(body.texture).toBe(textures["pose-b"]);
        expect(body.getBounds()).toMatchObject(feetBounds(1));
        renderer.animationBus.tick(500);
        expect(body.getBounds()).toMatchObject(feetBounds(midScale));
        renderer.animationBus.tick(500);
        expect(body.getBounds()).toMatchObject(feetBounds(2));
        expect(renderer.find("character").scale.x).toBe(1);
      },
    );

    it("adds, removes, reorders and changes children on the first frame", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: [
          box({
            children: [
              rect("first", 0, 0, 10, 10),
              rect("removed", 20, 0, 10, 10),
              rect("changed", 40, 0, 10, 10),
            ],
          }),
        ],
      });
      renderer.render({
        id: "b",
        elements: [
          box({
            children: [
              rect("changed", 60, 5, 30, 40),
              rect("added", 20, 0, 10, 10),
              rect("first", 0, 0, 10, 10),
            ],
          }),
        ],
        animations: [updateOf("box", fadeIn)],
      });

      const expectNextChildren = () => {
        expect(childLabels(renderer.find("box"))).toEqual([
          "changed",
          "added",
          "first",
        ]);
        expect(renderer.find("changed").getBounds()).toMatchObject({
          x: 160,
          y: 105,
          width: 30,
          height: 40,
        });
      };

      expectNextChildren();
      renderer.animationBus.tick(1000);
      expectNextChildren();
    });

    it("draws the content once when several animations run", () => {
      const renderer = createRenderer();
      renderer.render({ id: "a", elements: [character("pose-a")] });
      renderer.render({
        id: "b",
        elements: [character("pose-b", { x: 840, y: 500 })],
        animations: [
          updateOf("character", fadeIn, { id: "short" }),
          updateOf(
            "character",
            { x: { keyframes: [linear(840, 2000)] } },
            { id: "long" },
          ),
        ],
      });
      const container = renderer.find("character");

      renderer.animationBus.tick(1000);
      expect(container).toMatchObject({ x: 740, y: 700, alpha: 1 });
      expect(renderer.renderCompletes).toHaveLength(1);

      renderer.animationBus.tick(1000);
      expect(container).toMatchObject({ x: 840, y: 500, alpha: 1 });
      expect(renderer.renderCompletes).toHaveLength(2);
    });
  });

  describe("animated descendants", () => {
    it("runs a child's own update animation together with the container's", () => {
      const renderer = createRenderer();
      const state = (x, childX) => [
        box({ x, children: [rect("child", childX, 0, 10, 10)] }),
      ];
      renderer.render({ id: "a", elements: state(100, 0) });
      renderer.render({
        id: "b",
        elements: state(300, 80),
        animations: [
          updateOf("box", { x: { keyframes: [linear(300)] } }),
          updateOf("child", { x: { keyframes: [linear(80, 2000)] } }),
        ],
      });

      renderer.animationBus.tick(1000);
      expect(renderer.find("box").x).toBe(300);
      expect(renderer.find("child").x).toBe(40);
      expect(renderer.renderCompletes).toHaveLength(1);

      renderer.animationBus.tick(1000);
      expect(renderer.find("child").x).toBe(80);
      expect(renderer.renderCompletes).toEqual([
        { id: "a", aborted: false },
        { id: "b", aborted: false },
      ]);
    });

    it("updates a nested container inside an animated one", () => {
      const renderer = createRenderer();
      const state = (x, innerX, width) => [
        box({
          x,
          children: [
            {
              id: "inner",
              type: "container",
              x: innerX,
              y: 0,
              children: [rect("leaf", 0, 0, width, 10)],
            },
          ],
        }),
      ];
      renderer.render({ id: "a", elements: state(100, 0, 10) });
      renderer.render({
        id: "b",
        elements: state(300, 60, 50),
        animations: [
          updateOf("box", { x: { auto: { duration: 1000 } } }),
          updateOf("inner", { x: { auto: { duration: 1000 } } }),
        ],
      });

      expect(renderer.find("leaf").getBounds()).toMatchObject({
        x: 100,
        width: 50,
      });
      renderer.animationBus.tick(500);
      expect(renderer.find("leaf").getBounds()).toMatchObject({
        x: 230,
        width: 50,
      });
      renderer.animationBus.tick(500);
      expect(renderer.find("leaf").getBounds()).toMatchObject({
        x: 360,
        width: 50,
      });
      expect(renderer.renderCompletes).toHaveLength(2);
    });

    it("starts a text reveal together with the container's animation", async () => {
      const renderer = createRenderer();
      const line = (text) => ({
        id: "line",
        type: "text-revealing",
        x: 0,
        y: 0,
        width: 300,
        speed: 35,
        revealEffect: "softWipe",
        softWipe: { easing: "linear" },
        content: [{ text }],
        textStyle: { fontSize: 20, fontFamily: "Arial", breakWords: false },
      });
      const getWipe = () =>
        renderer.animationBus
          .getState()
          .animations.find(({ id }) => id === "line-soft-wipe");

      renderer.render({
        id: "a",
        elements: [box({ children: [line("The first line.")] })],
      });
      await settle();
      renderer.animationBus.tick(60000);
      await settle();
      expect(renderer.renderCompletes).toHaveLength(1);

      renderer.render({
        id: "b",
        elements: [box({ children: [line("Another line of text.")] })],
        animations: [updateOf("box", fadeIn)],
      });
      await settle();
      expect(getWipe()).toMatchObject({ currentTime: 0 });

      renderer.animationBus.tick(100);
      expect(getWipe()).toMatchObject({ currentTime: 100 });
      expect(renderer.find("box").alpha).toBeCloseTo(0.1);
      expect(renderer.renderCompletes).toHaveLength(1);

      renderer.animationBus.tick(60000);
      await settle();
      expect(renderer.renderCompletes).toEqual([
        { id: "a", aborted: false },
        { id: "b", aborted: false },
      ]);
    });

    it("runs a child's animation while a persistent one continues on the container", () => {
      const renderer = createRenderer();
      const elements = [
        box({ children: [rect("child", 0, 0, 10, 10, { alpha: 1 })] }),
      ];
      const breathe = updateOf(
        "box",
        { alpha: { keyframes: [linear(0.5), linear(1)] } },
        { playback: { continuity: "persistent", loop: true } },
      );
      renderer.render({ id: "a", elements });
      renderer.render({ id: "b", elements, animations: [breathe] });
      renderer.animationBus.tick(500);
      renderer.render({
        id: "c",
        elements,
        animations: [breathe, updateOf("child", fadeIn)],
      });

      expect(renderer.find("box").alpha).toBeCloseTo(0.75);
      expect(renderer.find("child").alpha).toBe(0);
      renderer.animationBus.tick(500);
      expect(renderer.find("box").alpha).toBeCloseTo(0.5);
      expect(renderer.find("child").alpha).toBeCloseTo(0.5);
    });
  });

  describe("timelines that target descendants", () => {
    const cards = (children) => [box({ children })];

    it("starts a changed child from its value on screen", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: cards([rect("card", 0, 0, 10, 10)]),
      });
      renderer.render({
        id: "b",
        elements: cards([
          rect("card", 400, 0, 50, 10),
          rect("added", 0, 50, 10, 10),
        ]),
        animations: [
          timelineOf("box", { card: { element: "card" } }, [
            {
              kind: "to",
              targets: "card",
              values: { x: 400 },
              duration: 1000,
              easing: "linear",
            },
          ]),
        ],
      });

      expect(renderer.find("added")).not.toBeNull();
      expect(renderer.find("card").getBounds()).toMatchObject({
        x: 100,
        width: 50,
      });
      renderer.animationBus.tick(500);
      expect(renderer.find("card").x).toBe(200);
      renderer.animationBus.tick(500);
      expect(renderer.find("card").x).toBe(400);
      expect(renderer.renderCompletes).toHaveLength(2);
    });

    it("animates a child that the same state adds", () => {
      const renderer = createRenderer();
      renderer.render({ id: "a", elements: cards([]) });
      renderer.render({
        id: "b",
        elements: cards([rect("added", 0, 0, 10, 10)]),
        animations: [
          timelineOf("box", { added: { element: "added" } }, [
            {
              kind: "fromTo",
              targets: "added",
              from: { alpha: 0 },
              to: { alpha: 1 },
              duration: 1000,
              easing: "linear",
            },
          ]),
        ],
      });

      renderer.animationBus.tick(500);
      expect(renderer.find("added").alpha).toBeCloseTo(0.5);
    });

    it("ends changed children on their next state and leaves the others", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: cards([
          rect("changed", 0, 0, 10, 10),
          rect("same", 0, 20, 10, 10),
        ]),
      });
      renderer.render({
        id: "b",
        elements: cards([
          rect("changed", 0, 0, 50, 10),
          rect("same", 0, 20, 10, 10),
        ]),
        animations: [
          timelineOf("box", { cards: { elements: ["changed", "same"] } }, [
            {
              kind: "to",
              targets: "cards",
              values: { x: 80 },
              duration: 1000,
              easing: "linear",
            },
          ]),
        ],
      });

      renderer.animationBus.tick(999);
      expect(renderer.find("changed").x).toBeCloseTo(80, 0);
      renderer.animationBus.tick(1);
      expect(renderer.find("changed").x).toBe(0);
      expect(renderer.find("same").x).toBe(80);
    });

    it.each([
      ["a removed child", [rect("added", 0, 50, 10, 10)], []],
      [
        "a child replaced with another type",
        [
          { id: "card", type: "container", children: [] },
          rect("added", 0, 50, 10, 10),
        ],
        [],
      ],
      [
        "a child with its own animation",
        [rect("card", 0, 0, 50, 10), rect("added", 0, 50, 10, 10)],
        [updateOf("card", { x: { keyframes: [linear(200)] } })],
      ],
    ])(
      "draws the content after a timeline that animates %s",
      (_name, nextChildren, animations) => {
        const renderer = createRenderer();
        renderer.render({
          id: "a",
          elements: cards([rect("card", 0, 0, 10, 10)]),
        });
        renderer.render({
          id: "b",
          elements: cards(nextChildren),
          animations: [
            timelineOf("box", { card: { element: "card" } }, [
              {
                kind: "to",
                targets: "card",
                values: { x: 100 },
                duration: 1000,
                easing: "linear",
              },
            ]),
            ...animations,
          ],
        });

        renderer.animationBus.tick(500);
        expect(renderer.find("card").x).toBe(50);
        expect(renderer.find("added")).toBeNull();
        renderer.animationBus.tick(500);
        expect(renderer.find("added")).not.toBeNull();
        renderer.animationBus.tick(1000);
        expect(renderer.renderCompletes).toHaveLength(2);
      },
    );
  });

  describe("blur and shader filters", () => {
    const blurOf = (container) => ({
      x: container._routeGraphicsBlur?.x,
      y: container._routeGraphicsBlur?.y,
    });

    it("tweens blur from the value on screen over the next content", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: [character("pose-a", { blur: { x: 8, y: 8 } })],
      });
      renderer.render({
        id: "b",
        elements: [character("pose-b")],
        animations: [
          updateOf("character", {
            blurX: { auto: { duration: 1000 } },
            blurY: { auto: { duration: 1000 } },
          }),
        ],
      });
      const container = renderer.find("character");

      expect(renderer.find("character-body").texture).toBe(textures["pose-b"]);
      expect(blurOf(container)).toEqual({ x: 8, y: 8 });
      renderer.animationBus.tick(500);
      expect(blurOf(container)).toEqual({ x: 4, y: 4 });
      renderer.animationBus.tick(500);
      expect(blurOf(container)).toEqual({ x: 0, y: 0 });
    });

    it("keeps a blur the animation leaves out until it ends", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: [character("pose-a", { blur: { x: 8, y: 8 } })],
      });
      renderer.render({
        id: "b",
        elements: [character("pose-b", { blur: { x: 2, y: 2 } })],
        animations: [updateOf("character", fadeIn)],
      });
      const container = renderer.find("character");

      renderer.animationBus.tick(500);
      expect(blurOf(container)).toEqual({ x: 8, y: 8 });
      renderer.animationBus.tick(500);
      expect(blurOf(container)).toEqual({ x: 2, y: 2 });
    });

    const grade = (amount) => ({
      id: "grade",
      type: "shader",
      parameters: { amount },
      source: {
        webgl: {
          fragment: `
            in vec2 vTextureCoord;
            out vec4 finalColor;
            uniform sampler2D uTexture;
            uniform float uAmount;
            void main() {
              finalColor = texture(uTexture, vTextureCoord) * uAmount;
            }
          `,
        },
        webgpu: {
          source: `
            struct VSOutput {
              @builtin(position) position: vec4<f32>,
              @location(0) uv: vec2<f32>,
            };
            @vertex fn mainVertex(@location(0) aPosition: vec2<f32>) -> VSOutput {
              return VSOutput(vec4<f32>(aPosition, 0.0, 1.0), aPosition);
            }
            @fragment fn mainFragment(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
              return vec4<f32>(uv, 0.0, 1.0);
            }
          `,
        },
      },
    });
    const uniformsOf = (container) => {
      const { uAmount, uResolution } =
        container.filters[0].resources.shaderUniforms.uniforms;
      return { amount: uAmount, resolution: [...uResolution] };
    };

    it("tweens a filter parameter over the next content, at its size", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: [character("pose-a", { filters: [grade(0)] })],
      });
      renderer.render({
        id: "b",
        elements: [character("pose-b", { filters: [grade(1)] })],
        animations: [
          updateOf("character", {
            filters: { grade: { amount: { keyframes: [linear(1)] } } },
          }),
        ],
      });
      const container = renderer.find("character");

      expect(renderer.find("character-body").texture).toBe(textures["pose-b"]);
      expect(uniformsOf(container)).toEqual({
        amount: 0,
        resolution: [200, 300],
      });
      renderer.animationBus.tick(500);
      expect(uniformsOf(container).amount).toBeCloseTo(0.5);
      renderer.animationBus.tick(500);
      expect(uniformsOf(container)).toEqual({
        amount: 1,
        resolution: [200, 300],
      });
    });

    it("keeps a filter the animation leaves out until it ends", () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: [character("pose-a", { filters: [grade(0.25)] })],
      });
      renderer.render({
        id: "b",
        elements: [character("pose-b", { filters: [grade(0.75)] })],
        animations: [updateOf("character", fadeIn)],
      });
      const container = renderer.find("character");

      renderer.animationBus.tick(500);
      expect(uniformsOf(container)).toEqual({
        amount: 0.25,
        resolution: [200, 300],
      });
      renderer.animationBus.tick(500);
      expect(uniformsOf(container)).toEqual({
        amount: 0.75,
        resolution: [200, 300],
      });
    });
  });

  describe("interaction", () => {
    const pointer = (overrides = {}) => ({ button: 0, ...overrides });

    it("hovers, presses and hit-tests the next content during the animation", () => {
      const renderer = createRenderer();
      const button = (width, payload) =>
        box({
          width,
          height: 50,
          hover: { inheritToChildren: true, payload },
          click: { inheritToChildren: true, payload },
          children: [
            {
              id: "icon",
              type: "sprite",
              src: "pose-a",
              x: 0,
              y: 0,
              width,
              height: 50,
              hover: { src: "pose-b" },
            },
          ],
        });
      renderer.render({ id: "a", elements: [button(50, { state: "a" })] });
      const container = renderer.find("box");
      container.emit("pointerover", {});
      expect(renderer.find("icon").texture.source).toBe(
        textures["pose-b"].source,
      );

      renderer.render({
        id: "b",
        elements: [button(200, { state: "b" })],
        animations: [updateOf("box", { x: { keyframes: [linear(400)] } })],
      });
      renderer.animationBus.tick(500);

      // The pointer never left, so the next children are hovered as well.
      expect(renderer.find("icon").texture.source).toBe(
        textures["pose-b"].source,
      );
      expect(container.hitArea).toMatchObject({ width: 200, height: 50 });
      expect(renderer.hitIds(420, 120)).toEqual(["icon"]);

      renderer.events.length = 0;
      container.emit("pointerdown", pointer());
      container.emit("pointerup", pointer());
      expect(renderer.events).toEqual([
        ["click", { _event: { id: "box" }, state: "b" }],
      ]);

      // The end of the animation does not bind the listeners again.
      renderer.animationBus.tick(500);
      container.emit("pointerup", pointer());
      expect(renderer.events).toHaveLength(2);
    });

    it("scrolls the next content and keeps the offset when the animation ends", () => {
      const renderer = createRenderer();
      const list = (rows) =>
        box({
          width: 100,
          height: 100,
          scroll: true,
          children: Array.from({ length: rows }, (_, index) =>
            rect(`row-${index}`, 0, index * 100, 100, 100),
          ),
        });
      renderer.render({ id: "a", elements: [list(2)] });
      renderer.find("box").emit("wheel", { deltaX: 0, deltaY: 30 });
      renderer.render({
        id: "b",
        elements: [list(4)],
        animations: [updateOf("box", fadeIn)],
      });
      const container = renderer.find("box");
      const content = renderer.find("box-content");

      expect(childLabels(content)).toEqual([
        "row-0",
        "row-1",
        "row-2",
        "row-3",
      ]);
      expect(content.y).toBe(-30);

      renderer.animationBus.tick(500);
      container.emit("wheel", { deltaX: 0, deltaY: 170 });
      expect(content.y).toBe(-200);

      renderer.animationBus.tick(500);
      expect(renderer.find("box-content")).toBe(content);
      expect(content.y).toBe(-200);
    });
  });

  describe("interrupted and repeated renders", () => {
    const next = () =>
      character("pose-b", { x: 840, y: 600, scaleX: 2, scaleY: 2, alpha: 0.8 });
    const showsNextState = (renderer) => {
      const container = renderer.find("character");
      expect(renderer.find("character-body").texture).toBe(textures["pose-b"]);
      expect(renderer.find("character-body").getBounds()).toMatchObject({
        x: 640,
        y: 0,
        width: 400,
        height: 600,
      });
      expect(container.alpha).toBeCloseTo(0.8);
      expect(container._routeGraphicsBlur).toBeUndefined();
    };
    const start = () => {
      const renderer = createRenderer();
      renderer.render({
        id: "a",
        elements: [character("pose-a", { blur: { x: 8, y: 8 } })],
      });
      renderer.render({
        id: "b",
        elements: [next()],
        animations: [updateOf("character", fadeIn)],
      });
      renderer.animationBus.tick(300);
      return renderer;
    };

    it("reaches the next state when the same state renders without animations", () => {
      const renderer = start();

      // Completing a line early renders its state again without animations.
      renderer.render({ id: "skip", elements: [next()] });

      showsNextState(renderer);
      expect(renderer.renderCompletes).toEqual([
        { id: "a", aborted: false },
        { id: "b", aborted: true },
        { id: "skip", aborted: false },
      ]);
      renderer.animationBus.tick(1000);
      showsNextState(renderer);
      expect(renderer.renderCompletes).toHaveLength(3);
    });

    it("moves on from the next state when another state interrupts", () => {
      const renderer = start();

      renderer.render({
        id: "c",
        elements: [character("pose-a", { x: 940 })],
        animations: [
          updateOf("character", { x: { keyframes: [linear(940)] } }),
        ],
      });

      const container = renderer.find("character");
      expect(renderer.find("character-body").texture).toBe(textures["pose-a"]);
      expect(container.x).toBe(840);
      renderer.animationBus.tick(500);
      expect(container.x).toBe(890);
      renderer.animationBus.tick(500);
      expect(renderer.find("character-body").getBounds()).toMatchObject({
        x: 890,
        y: 500,
        width: 100,
        height: 200,
      });
      expect(renderer.renderCompletes).toEqual([
        { id: "a", aborted: false },
        { id: "b", aborted: true },
        { id: "c", aborted: false },
      ]);
    });

    it("plays the animation again when the same state renders with it", () => {
      const renderer = start();
      const body = renderer.find("character-body");

      renderer.render({
        id: "b-again",
        elements: [next()],
        animations: [updateOf("character", fadeIn)],
      });

      expect(renderer.find("character-body")).toBe(body);
      expect(renderer.find("character").alpha).toBe(0);
      renderer.animationBus.tick(500);
      expect(renderer.find("character").alpha).toBeCloseTo(0.5);
      renderer.animationBus.tick(500);
      expect(renderer.find("character").alpha).toBe(1);
      expect(renderer.renderCompletes).toEqual([
        { id: "a", aborted: false },
        { id: "b", aborted: true },
        { id: "b-again", aborted: false },
      ]);
    });

    it("skips to the end when the clock is set past the animation", () => {
      const renderer = start();

      renderer.animationBus.setTime(5000);

      showsNextState(renderer);
      expect(renderer.renderCompletes).toEqual([
        { id: "a", aborted: false },
        { id: "b", aborted: false },
      ]);
    });
  });
});
