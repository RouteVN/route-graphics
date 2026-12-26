import {
  Container,
  EventBoundary,
  FederatedPointerEvent,
  FederatedWheelEvent,
  updateRenderGroupTransforms,
} from "pixi.js";
import "pixi.js/events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAnimationBus } from "../../src/plugins/animations/animationBus.js";
import { containerPlugin } from "../../src/plugins/elements/container/index.js";
import { installTouchScrolling } from "../../src/plugins/elements/container/util/touchScrolling.js";
import { inputPlugin } from "../../src/plugins/elements/input/index.js";
import { rectPlugin } from "../../src/plugins/elements/rect/index.js";
import { getRectEffectiveAppearance } from "../../src/plugins/elements/rect/rectAppearanceRuntime.js";
import { renderElements } from "../../src/plugins/elements/renderElements.js";
import { sliderPlugin } from "../../src/plugins/elements/slider/index.js";
import { installHoverPassThrough } from "../../src/plugins/elements/util/hoverPassThrough.js";

const plugins = [containerPlugin, rectPlugin, sliderPlugin, inputPlugin];

const createStage = ({ canvasScale = 1 } = {}) => {
  const root = new Container({ isRenderGroup: true });
  const boundary = new EventBoundary(root);
  const canvas = document.createElement("canvas");
  const eventHandler = vi.fn();
  const app = {
    canvas,
    audioStage: { add: vi.fn() },
    ticker: { add: vi.fn(), remove: vi.fn() },
    inputDomBridge: {
      mount: vi.fn(),
      update: vi.fn(),
      unmount: vi.fn(),
      focus: vi.fn(),
      setSelection: vi.fn(),
    },
  };
  installHoverPassThrough(boundary);
  const uninstall = installTouchScrolling({ boundary, canvas });

  const animationBus = createAnimationBus();
  let prevTree = [];
  const updateTransforms = () =>
    updateRenderGroupTransforms(root.renderGroup, true);
  const render = (elements) => {
    const nextTree = elements.map((state) =>
      plugins
        .find(({ type }) => type === state.type)
        .parse({ state, parserPlugins: plugins }),
    );
    renderElements({
      app,
      parent: root,
      prevComputedTree: prevTree,
      nextComputedTree: nextTree,
      animations: [],
      animationBus,
      completionTracker: { getVersion: () => 0, track() {}, complete() {} },
      eventHandler,
      elementPlugins: plugins,
      signal: new AbortController().signal,
    });
    prevTree = nextTree;
    updateTransforms();
  };

  // Points are canvas pixels. A canvas shown at half its size reports half
  // the distance in client pixels.
  const send = (type, x, y, { id = 1, pointerType = "touch" } = {}) => {
    const event = new FederatedPointerEvent(boundary);
    event.type = type;
    event.pointerId = id;
    event.pointerType = pointerType;
    event.button = type === "pointermove" ? -1 : 0;
    event.buttons = type.startsWith("pointerup") ? 0 : 1;
    event.global.set(x, y);
    event.screen.set(x, y);
    event.client.set(x * canvasScale, y * canvasScale);
    boundary.mapEvent(event);
    updateTransforms();
  };

  return {
    app,
    boundary,
    canvas,
    render,
    send,
    uninstall,
    find: (id) => root.getChildByLabel(id, true),
    offset: (id) => {
      const { x, y } = root.getChildByLabel(`${id}-content`, true);
      return { x, y };
    },
    down: (x, y, options) => send("pointerdown", x, y, options),
    move: (x, y, options) => send("pointermove", x, y, options),
    up: (x, y, options) => send("pointerup", x, y, options),
    drag: ([fromX, fromY], [toX, toY], options) => {
      send("pointerdown", fromX, fromY, options);
      for (let step = 1; step <= 4; step += 1) {
        send(
          "pointermove",
          fromX + ((toX - fromX) * step) / 4,
          fromY + ((toY - fromY) * step) / 4,
          options,
        );
      }
      send("pointerup", toX, toY, options);
    },
    // Emitted events other than hover, as "name:id".
    events: () =>
      eventHandler.mock.calls
        .filter(([name]) => name !== "hover")
        .map(([name, payload]) => `${name}:${payload._event.id}`),
  };
};

const item = (id, overrides = {}) => ({
  id,
  type: "rect",
  x: 0,
  y: 0,
  width: 300,
  height: 200,
  fill: "#4d4d4d",
  click: { fill: "#ffffff", payload: { item: id } },
  ...overrides,
});

const items = (prefix, count, overrides) =>
  Array.from({ length: count }, (_, index) =>
    item(`${prefix}-${index + 1}`, overrides),
  );

// 1200 pixels of content in a viewport of 500.
const list = (overrides = {}) => ({
  id: "list",
  type: "container",
  x: 0,
  y: 0,
  width: 300,
  height: 500,
  direction: "vertical",
  scroll: true,
  children: items("item", 6),
  ...overrides,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("scrolling a container by touch", () => {
  it.each(["touch", "pen"])(
    "a %s drag scrolls the content and presses nothing",
    (pointerType) => {
      const stage = createStage();
      stage.render([list({ click: { payload: { from: "list" } } })]);

      stage.drag([150, 450], [150, 200], { pointerType });

      // The first 10 pixels decide that the press is a drag.
      expect(stage.offset("list")).toEqual({ x: 0, y: -240 });
      expect(stage.events()).toEqual([]);

      stage.drag([150, 200], [150, 450], { pointerType });
      expect(stage.offset("list").y).toBe(0);
    },
  );

  it("a tap that moves a little still presses the item under it", () => {
    const stage = createStage();
    stage.render([list()]);

    stage.down(150, 450);
    stage.move(156, 456);
    stage.up(156, 456);

    expect(stage.offset("list").y).toBe(0);
    expect(stage.events()).toEqual(["click:item-3"]);
  });

  it("measures the distance on screen when the canvas is scaled", () => {
    const stage = createStage({ canvasScale: 0.5 });
    stage.render([list()]);

    // 18 canvas pixels are 9 on screen.
    stage.down(150, 400);
    stage.move(150, 382);
    stage.up(150, 382);
    expect(stage.events()).toEqual(["click:item-2"]);

    stage.drag([150, 400], [150, 200]);
    expect(stage.offset("list").y).toBe(-180);
    expect(stage.events()).toHaveLength(1);
  });

  it("releases the pressed item as soon as the drag starts", () => {
    const stage = createStage();
    stage.render([list()]);
    const pressed = stage.find("item-3");
    const onRelease = vi.fn();
    pressed.on("pointerupoutside", onRelease);

    stage.down(150, 450);
    stage.move(150, 445);
    expect(onRelease).not.toHaveBeenCalled();
    stage.move(150, 400);
    expect(onRelease).toHaveBeenCalledTimes(1);
    stage.move(150, 350);
    stage.up(150, 350);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });

  it("leaves no item highlighted, also when a container passes its hover on", () => {
    const stage = createStage();
    const cards = Array.from({ length: 6 }, (_, index) => ({
      id: `card-${index + 1}`,
      type: "container",
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      hover: { inheritToChildren: true },
      children: [
        item(`face-${index + 1}`, {
          click: undefined,
          hover: { fill: "#ffffff" },
        }),
      ],
    }));
    stage.render([list({ children: cards })]);
    const highlighted = () =>
      cards
        .map((_, index) => `face-${index + 1}`)
        .filter(
          (id) => getRectEffectiveAppearance(stage.find(id)).fill === "#ffffff",
        );

    stage.down(150, 450);
    stage.move(150, 445);
    expect(highlighted()).toEqual(["face-3"]);

    // The drag starts while the finger is still inside the item.
    stage.move(150, 435);
    expect(highlighted()).toEqual([]);

    stage.move(150, 350);
    stage.up(150, 350);
    expect(stage.offset("list").y).toBe(-90);
    expect(highlighted()).toEqual([]);
  });

  it("does not press an element outside that the drag ends over", () => {
    const stage = createStage();
    stage.render([list(), item("outside", { y: 600 })]);

    stage.drag([150, 100], [150, 700]);
    expect(stage.events()).toEqual([]);

    // The next press of the same pointer works again.
    stage.down(150, 700);
    stage.up(150, 700);
    expect(stage.events()).toEqual(["click:outside"]);
  });

  it("a sideways drag over a vertical list presses nothing either", () => {
    const stage = createStage();
    stage.render([list()]);

    stage.drag([50, 450], [250, 450]);

    expect(stage.offset("list")).toEqual({ x: 0, y: 0 });
    expect(stage.events()).toEqual([]);
  });

  it("leaves a mouse drag as it is", () => {
    const stage = createStage();
    stage.render([list()]);

    stage.drag([150, 450], [150, 200], { pointerType: "mouse" });

    expect(stage.offset("list").y).toBe(0);
    expect(stage.events()).toEqual(["click:item-2"]);
  });

  it("leaves a container that does not overflow or does not scroll as it is", () => {
    const stage = createStage();
    stage.render([
      list({ children: items("short", 2) }),
      list({ id: "fixed", x: 400, scroll: false, anchorToBottom: true }),
    ]);

    stage.drag([150, 350], [150, 100]);
    stage.drag([550, 100], [550, 350]);

    expect(stage.find("list-content")).toBeNull();
    expect(stage.offset("fixed").y).toBe(-700);
    expect(stage.events()).toEqual(["click:short-1", "click:item-6"]);
  });

  it("stops at both ends and goes back at once", () => {
    const stage = createStage();
    stage.render([list()]);

    stage.down(150, 450);
    stage.move(150, -900);
    expect(stage.offset("list").y).toBe(-700);
    stage.move(150, -800);
    expect(stage.offset("list").y).toBe(-600);
    stage.move(150, 2000);
    expect(stage.offset("list").y).toBe(0);
    stage.up(150, 2000);
    expect(stage.events()).toEqual([]);
  });

  it("keeps the content under the finger in a rotated and scaled parent", () => {
    const stage = createStage();
    stage.render([
      {
        id: "parent",
        type: "container",
        x: 600,
        y: 100,
        rotation: 30,
        scaleX: 0.5,
        scaleY: -0.5,
        children: [list()],
      },
    ]);
    const content = stage.find("list-content");
    const start = stage.find("list").toGlobal({ x: 75, y: 200 });
    const end = stage.find("list").toGlobal({ x: 75, y: 100 });
    // The content that is under the finger once the drag has started.
    const grabbed = stage.find("list").toGlobal({ x: 75, y: 190 });
    const held = content.toLocal(grabbed);

    stage.drag([start.x, start.y], [end.x, end.y]);

    const heldNow = content.toGlobal(held);
    expect(heldNow.x).toBeCloseTo(end.x, 1);
    expect(heldNow.y).toBeCloseTo(end.y, 1);
    expect(stage.events()).toEqual([]);
  });

  it("scrolls a right-to-left row from its right end", () => {
    const stage = createStage();
    stage.render([
      list({
        direction: "horizontal",
        readingDirection: "rtl",
        height: 200,
      }),
    ]);

    stage.drag([50, 100], [250, 100]);

    expect(stage.offset("list")).toEqual({ x: 190, y: 0 });
    expect(stage.events()).toEqual([]);
  });

  it("keeps scrolling when the finger leaves the canvas", () => {
    const stage = createStage();
    stage.render([list()]);

    stage.down(150, 300);
    stage.move(150, 200);
    stage.move(-400, -50);
    expect(stage.offset("list").y).toBe(-340);
    stage.send("pointerupoutside", -400, -50);

    // The finger is up, so moves no longer scroll.
    stage.move(150, 400);
    expect(stage.offset("list").y).toBe(-340);
    expect(stage.events()).toEqual([]);
  });

  it.each(["pointercancel", "lostpointercapture"])(
    "stops when the canvas receives %s",
    (type) => {
      const stage = createStage();
      stage.render([list()]);
      stage.down(150, 450);
      stage.move(150, 300);
      expect(stage.offset("list").y).toBe(-140);

      stage.canvas.dispatchEvent(
        Object.assign(new window.Event(type), { pointerId: 1 }),
      );
      stage.move(150, 100);
      expect(stage.offset("list").y).toBe(-140);

      // Another finger can scroll the container.
      stage.drag([150, 450], [150, 350], { id: 2 });
      expect(stage.offset("list").y).toBe(-230);
      expect(stage.events()).toEqual([]);
    },
  );

  it("adds to wheel scrolling during a drag", () => {
    const stage = createStage();
    stage.render([list()]);
    stage.down(150, 450);
    stage.move(150, 400);

    const wheel = new FederatedWheelEvent(stage.boundary);
    wheel.type = "wheel";
    wheel.deltaY = 100;
    wheel.global.set(150, 400);
    stage.boundary.mapEvent(wheel);
    expect(stage.offset("list").y).toBe(-140);

    stage.move(150, 390);
    expect(stage.offset("list").y).toBe(-150);
  });

  it("stops handling touches after it is uninstalled", () => {
    const stage = createStage();
    stage.render([list()]);
    stage.uninstall();

    stage.drag([150, 450], [150, 200]);

    expect(stage.offset("list").y).toBe(0);
    expect(stage.events()).toEqual(["click:item-2"]);
  });
});

describe("a second finger", () => {
  it("neither presses nor moves a container that is being dragged", () => {
    const stage = createStage();
    stage.render([list()]);

    stage.down(150, 450);
    stage.move(150, 400);
    expect(stage.offset("list").y).toBe(-40);

    stage.down(150, 100, { id: 2 });
    stage.move(150, 300, { id: 2 });
    expect(stage.offset("list").y).toBe(-40);
    stage.move(150, 380);
    expect(stage.offset("list").y).toBe(-60);

    // It takes over when the first finger is lifted, without a jump.
    stage.up(150, 380);
    expect(stage.offset("list").y).toBe(-60);
    stage.move(150, 290, { id: 2 });
    expect(stage.offset("list").y).toBe(-70);
    stage.up(150, 290, { id: 2 });
    expect(stage.events()).toEqual([]);
  });

  it("presses and scrolls elsewhere on its own", () => {
    const stage = createStage();
    stage.render([
      list(),
      list({ id: "other", x: 400, children: items("other", 6) }),
      item("button", { x: 800 }),
    ]);

    stage.down(150, 450);
    stage.move(150, 400);
    stage.drag([550, 450], [550, 350], { id: 2 });
    stage.down(900, 100, { id: 3 });
    stage.up(900, 100, { id: 3 });
    stage.move(150, 350);

    expect(stage.offset("other").y).toBe(-90);
    expect(stage.offset("list").y).toBe(-90);
    expect(stage.events()).toEqual(["click:button"]);
  });
});

describe("who gets the drag", () => {
  const slider = {
    id: "slider",
    type: "slider",
    x: 0,
    y: 0,
    width: 300,
    height: 100,
    direction: "horizontal",
    min: 0,
    max: 100,
    initialValue: 0,
    change: { payload: {} },
  };
  const input = {
    id: "input",
    type: "input",
    x: 0,
    y: 0,
    width: 300,
    height: 100,
    value: "Hello",
  };

  it("a slider keeps it", () => {
    const stage = createStage();
    stage.render([list({ children: [slider, ...items("item", 6)] })]);

    stage.drag([50, 50], [250, 300]);

    expect(stage.offset("list").y).toBe(0);
    expect(
      stage.events().filter((name) => name === "change:slider"),
    ).not.toHaveLength(0);
  });

  it("an element with drag events keeps it", () => {
    const stage = createStage();
    const drag = {
      start: { payload: {} },
      move: { payload: {} },
      end: { payload: {} },
    };
    stage.render([
      list({
        children: [
          item("card", { click: undefined, drag }),
          ...items("item", 6),
        ],
      }),
    ]);

    stage.drag([150, 50], [150, 150]);

    expect(stage.offset("list").y).toBe(0);
    expect(stage.events()).toEqual([
      "dragStart:card",
      ...Array(4).fill("dragMove:card"),
      "dragEnd:card",
    ]);

    // Without its drag events, the element scrolls with the list.
    stage.render([
      list({
        children: [item("card"), ...items("item", 6)],
      }),
    ]);
    stage.drag([150, 150], [150, 50]);
    expect(stage.offset("list").y).toBe(-90);
  });

  it("a text input keeps it to select text, unless it is disabled", () => {
    const stage = createStage();
    const render = (overrides) =>
      stage.render([
        list({
          children: [{ ...input, ...overrides }, ...items("item", 6)],
        }),
      ]);
    render();

    stage.drag([50, 80], [250, 10]);
    expect(stage.offset("list").y).toBe(0);
    expect(stage.app.inputDomBridge.setSelection).toHaveBeenCalled();

    render({ disabled: true });
    stage.drag([50, 80], [50, 10]);
    expect(stage.offset("list").y).toBe(-60);
  });

  it("the scrollbar keeps it", () => {
    const stage = createStage();
    const part = { src: "" };
    stage.render([
      list({
        scrollbar: {
          vertical: { thickness: 20, track: part, thumb: { length: 100 } },
        },
      }),
    ]);

    // The thumb goes down, so the content goes up.
    stage.drag([290, 50], [290, 250]);

    expect(stage.offset("list").y).toBe(-350);
    expect(stage.events()).toEqual([]);
  });

  it("a nested container takes the drags along its own axis", () => {
    const stage = createStage();
    stage.render([
      list({
        children: [
          list({
            id: "row",
            height: 200,
            direction: "horizontal",
            children: items("card", 3),
          }),
          ...items("item", 6),
        ],
      }),
    ]);

    stage.drag([250, 100], [100, 90]);
    expect(stage.offset("row")).toEqual({ x: expect.closeTo(-140, 0), y: 0 });
    expect(stage.offset("list").y).toBe(0);

    stage.drag([150, 150], [140, 50]);
    expect(stage.offset("row").x).toBeCloseTo(-140, 0);
    expect(stage.offset("list").y).toBeCloseTo(-90, 0);
    expect(stage.events()).toEqual([]);
  });

  it("the container around takes a drag that a nested one at its end cannot follow", () => {
    const stage = createStage();
    stage.render([
      list({
        children: [
          list({ id: "inner", height: 300, children: items("inner", 2) }),
          ...items("item", 6),
        ],
      }),
    ]);

    // The nested list has 100 pixels to go. It keeps the drag it started.
    stage.drag([150, 280], [150, 80]);
    expect(stage.offset("inner").y).toBe(-100);
    expect(stage.offset("list").y).toBe(0);

    stage.drag([150, 280], [150, 180]);
    expect(stage.offset("inner").y).toBe(-100);
    expect(stage.offset("list").y).toBe(-90);
    expect(stage.events()).toEqual([]);
  });
});

describe("rendering during a drag", () => {
  it("keeps scrolling a container whose children change", () => {
    const stage = createStage();
    stage.render([list()]);
    stage.down(150, 450);
    stage.move(150, 300);
    expect(stage.offset("list").y).toBe(-140);

    stage.render([list({ children: items("item", 8) })]);
    expect(stage.offset("list").y).toBe(-140);
    stage.move(150, -1000);

    // The end of the content that was added.
    expect(stage.offset("list").y).toBe(-1100);
    stage.up(150, -1000);
    expect(stage.events()).toEqual([]);
  });

  it("follows the finger when the container itself moves", () => {
    const stage = createStage();
    stage.render([list()]);
    stage.down(150, 450);
    stage.move(150, 300);

    stage.render([list({ y: 100 })]);
    stage.move(150, 280);

    expect(stage.offset("list").y).toBe(-160);
  });

  it("dialogue history opens at its end, and new lines keep the place that was scrolled to", () => {
    const stage = createStage();
    const history = (count) =>
      list({ anchorToBottom: true, children: items("line", count) });
    stage.render([history(6)]);
    expect(stage.offset("list").y).toBe(-700);

    stage.drag([150, 100], [150, 310]);
    expect(stage.offset("list").y).toBe(-500);
    stage.render([history(7)]);
    expect(stage.offset("list").y).toBe(-500);

    stage.drag([150, 450], [150, -200]);
    expect(stage.offset("list").y).toBe(-900);
    stage.render([history(8)]);
    expect(stage.offset("list").y).toBe(-1100);
  });

  it.each([
    ["is removed", []],
    ["stops scrolling", [list({ scroll: false })]],
    ["has nothing left to scroll", [list({ children: items("item", 2) })]],
  ])("presses nothing when the container %s", (_, nextElements) => {
    const stage = createStage();
    const behind = item("behind", { height: 500 });
    stage.render([behind, list()]);

    stage.down(150, 450);
    stage.move(150, 300);
    stage.render([behind, ...nextElements]);
    stage.move(150, 200);
    stage.up(150, 200);

    expect(stage.events()).toEqual([]);
    stage.down(150, 50);
    stage.up(150, 50);
    expect(stage.events()).toHaveLength(1);
  });

  it("does not lose its place when the container shrinks to nothing", () => {
    const stage = createStage();
    stage.render([list()]);
    stage.down(150, 450);
    stage.move(150, 300);

    const container = stage.find("list");
    container.scale.set(0);
    stage.move(150, 250);
    container.scale.set(1);
    stage.move(150, 240);

    expect(stage.offset("list").y).toBe(-150);
  });
});
