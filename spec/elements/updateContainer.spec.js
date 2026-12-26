import { Container, Rectangle } from "pixi.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupScrolling } from "../../src/plugins/elements/container/util/scrollingUtils.js";

vi.mock("../../src/plugins/elements/renderElements.js", () => ({
  renderElements: vi.fn(),
}));

import { renderElements } from "../../src/plugins/elements/renderElements.js";
import { updateContainer } from "../../src/plugins/elements/container/updateContainer.js";
import {
  getElementRenderState,
  setElementRenderState,
} from "../../src/plugins/elements/elementRenderState.js";

describe("updateContainer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders into container when scroll is enabled but content does not overflow", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    parent.addChild(containerElement);

    const prevElement = {
      id: "container-1",
      type: "container",
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      alpha: 1,
      scroll: true,
      children: [],
    };

    const nextElement = {
      ...prevElement,
      children: [
        {
          id: "child-1",
          type: "rect",
          x: 0,
          y: 0,
          width: 50,
          height: 50,
        },
      ],
    };

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement,
      nextElement,
      eventHandler: vi.fn(),
      animations: [],
      animationBus: { dispatch: vi.fn() },
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
    });

    expect(renderElements).toHaveBeenCalledTimes(1);
    expect(renderElements.mock.calls[0][0].parent).toBe(containerElement);
  });

  it("keeps pointer interactivity when scroll is toggled off", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    parent.addChild(containerElement);

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement: {
        id: "container-1",
        type: "container",
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        alpha: 1,
        scroll: true,
        children: [],
      },
      nextElement: {
        id: "container-1",
        type: "container",
        x: 0,
        y: 0,
        width: 200,
        height: 200,
        alpha: 1,
        scroll: false,
        children: [],
        hover: {
          payload: { source: "hover" },
        },
      },
      eventHandler: vi.fn(),
      animations: [],
      animationBus: { dispatch: vi.fn() },
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
    });

    expect(containerElement.eventMode).toBe("static");
    expect(containerElement.hitArea).toBeInstanceOf(Rectangle);
    expect(containerElement.hitArea.width).toBe(200);
    expect(containerElement.hitArea.height).toBe(200);
  });

  it("applies updated rotation around the computed anchor origin", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    parent.addChild(containerElement);

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement: {
        id: "container-1",
        type: "container",
        x: 0,
        y: 0,
        width: 240,
        height: 120,
        originX: 120,
        originY: 60,
        rotation: 0,
        alpha: 1,
        children: [],
      },
      nextElement: {
        id: "container-1",
        type: "container",
        x: 200,
        y: 150,
        width: 240,
        height: 120,
        originX: 120,
        originY: 60,
        rotation: 45,
        alpha: 1,
        children: [],
      },
      eventHandler: vi.fn(),
      animations: [],
      animationBus: { dispatch: vi.fn() },
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
    });

    expect(containerElement.pivot.x).toBe(120);
    expect(containerElement.pivot.y).toBe(60);
    expect(containerElement.x).toBe(320);
    expect(containerElement.y).toBe(210);
    expect(containerElement.rotation).toBeCloseTo(Math.PI / 4);
  });

  it("rebuilds scrolling and anchors to bottom when messages are appended", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    parent.addChild(containerElement);

    const prevElement = {
      id: "container-1",
      type: "container",
      x: 0,
      y: 0,
      width: 100,
      height: 200,
      alpha: 1,
      scroll: true,
      anchorToBottom: true,
      children: [
        {
          id: "message-1",
          type: "rect",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
        },
        {
          id: "message-2",
          type: "rect",
          x: 0,
          y: 105,
          width: 100,
          height: 100,
        },
        {
          id: "message-3",
          type: "rect",
          x: 0,
          y: 210,
          width: 100,
          height: 100,
        },
      ],
    };

    const nextElement = {
      ...prevElement,
      children: [
        ...prevElement.children,
        {
          id: "message-4",
          type: "rect",
          x: 0,
          y: 315,
          width: 100,
          height: 100,
        },
      ],
    };

    for (const child of prevElement.children) {
      const childContainer = new Container();
      childContainer.label = child.id;
      containerElement.addChild(childContainer);
    }

    setupScrolling({
      container: containerElement,
      element: prevElement,
    });

    const previousContentContainer = containerElement.children.find(
      (child) => child.label === "container-1-content",
    );
    expect(previousContentContainer).toBeDefined();
    expect(previousContentContainer.y).toBe(-110);

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement,
      nextElement,
      eventHandler: vi.fn(),
      animations: [],
      animationBus: { dispatch: vi.fn() },
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
    });

    const nextContentContainer = containerElement.children.find(
      (child) => child.label === "container-1-content",
    );

    expect(nextContentContainer).toBeDefined();
    expect(nextContentContainer).not.toBe(previousContentContainer);
    expect(nextContentContainer.y).toBe(-215);
    expect(containerElement.eventMode).toBe("static");
    expect(containerElement.hitArea).not.toBeNull();
    expect(renderElements).toHaveBeenCalledTimes(1);
    expect(renderElements.mock.calls[0][0].parent).toBe(nextContentContainer);
  });

  it("uses anchored viewport without wheel interaction when scroll is disabled", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    parent.addChild(containerElement);

    const prevElement = {
      id: "container-1",
      type: "container",
      x: 0,
      y: 0,
      width: 100,
      height: 200,
      alpha: 1,
      scroll: false,
      anchorToBottom: true,
      children: [
        {
          id: "message-1",
          type: "rect",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
        },
        {
          id: "message-2",
          type: "rect",
          x: 0,
          y: 105,
          width: 100,
          height: 100,
        },
        {
          id: "message-3",
          type: "rect",
          x: 0,
          y: 210,
          width: 100,
          height: 100,
        },
      ],
    };

    const nextElement = {
      ...prevElement,
      children: [
        ...prevElement.children,
        {
          id: "message-4",
          type: "rect",
          x: 0,
          y: 315,
          width: 100,
          height: 100,
        },
      ],
    };

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement,
      nextElement,
      eventHandler: vi.fn(),
      animations: [],
      animationBus: { dispatch: vi.fn() },
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
    });

    const contentContainer = containerElement.children.find(
      (child) => child.label === "container-1-content",
    );

    expect(contentContainer).toBeDefined();
    expect(contentContainer.y).toBe(-215);
    expect(containerElement.eventMode).not.toBe("static");
    expect(containerElement.hitArea).toBeNull();
    expect(renderElements).toHaveBeenCalledTimes(1);
    expect(renderElements.mock.calls[0][0].parent).toBe(contentContainer);

    containerElement.emit("wheel", {
      deltaX: 0,
      deltaY: -100,
      shiftKey: false,
      preventDefault: vi.fn(),
    });

    expect(contentContainer.y).toBe(-215);
  });

  it("does not create anchored viewport when there is no overflow", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    parent.addChild(containerElement);

    const prevElement = {
      id: "container-1",
      type: "container",
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      alpha: 1,
      scroll: false,
      anchorToBottom: true,
      children: [],
    };

    const nextElement = {
      ...prevElement,
      children: [
        {
          id: "message-1",
          type: "rect",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
        },
      ],
    };

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement,
      nextElement,
      eventHandler: vi.fn(),
      animations: [],
      animationBus: { dispatch: vi.fn() },
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
    });

    const contentContainer = containerElement.children.find(
      (child) => child.label === "container-1-content",
    );
    const clip = containerElement.children.find(
      (child) => child.label === "container-1-clip",
    );

    expect(contentContainer).toBeUndefined();
    expect(clip).toBeUndefined();
    expect(renderElements).toHaveBeenCalledTimes(1);
    expect(renderElements.mock.calls[0][0].parent).toBe(containerElement);
  });

  it("resets transient container scale when returning to an unscaled state", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    containerElement.scale.set(1.5, 1.5);
    parent.addChild(containerElement);

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement: {
        id: "container-1",
        type: "container",
        x: 0,
        y: 0,
        alpha: 1,
        scaleX: 1.5,
        scaleY: 1.5,
        children: [],
      },
      nextElement: {
        id: "container-1",
        type: "container",
        x: 0,
        y: 0,
        alpha: 1,
        scaleX: 1,
        scaleY: 1,
        children: [],
      },
      eventHandler: vi.fn(),
      animations: [],
      animationBus: { dispatch: vi.fn() },
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
    });

    expect(containerElement.scale.x).toBe(1);
    expect(containerElement.scale.y).toBe(1);
  });

  it("renders its content before an update animation and commits after it", () => {
    const parent = new Container();
    const containerElement = new Container();
    containerElement.label = "container-1";
    parent.addChild(containerElement);
    const prevElement = {
      id: "container-1",
      type: "container",
      x: 0,
      y: 0,
      width: 20,
      height: 20,
      alpha: 1,
      children: [],
    };
    const nextElement = {
      ...prevElement,
      width: 100,
      children: [
        {
          id: "next-child",
          type: "rect",
          x: 0,
          y: 0,
          width: 20,
          height: 20,
        },
      ],
    };
    const animationBus = { dispatch: vi.fn() };
    const commitRenderState = vi.fn();
    setElementRenderState(containerElement, prevElement);

    updateContainer({
      app: { audioStage: { add: vi.fn() } },
      parent,
      prevElement,
      nextElement,
      eventHandler: vi.fn(),
      animations: [
        {
          id: "move-container",
          targetId: "container-1",
          type: "update",
          tween: {
            x: {
              initialValue: 0,
              keyframes: [{ duration: 100, value: 10 }],
            },
          },
        },
      ],
      animationBus,
      elementPlugins: [],
      zIndex: 0,
      completionTracker: {
        getVersion: () => 0,
        track: () => {},
        complete: () => {},
      },
      signal: new AbortController().signal,
      commitRenderState,
    });

    // Hit tests read the rendered snapshot, so it describes the content on
    // screen from the first frame.
    expect(getElementRenderState(containerElement)).toBe(nextElement);
    expect(renderElements).toHaveBeenCalledTimes(1);
    expect(commitRenderState).not.toHaveBeenCalled();

    animationBus.dispatch.mock.calls[0][0].payload.onComplete();

    expect(getElementRenderState(containerElement)).toBe(nextElement);
    expect(renderElements).toHaveBeenCalledTimes(1);
    expect(commitRenderState).toHaveBeenCalledTimes(1);
  });
});
