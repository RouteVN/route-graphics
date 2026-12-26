import { isDragOwner } from "../../util/dragOwner.js";

// How far a finger or a pen moves, in CSS pixels, before its press becomes a
// drag. CSS pixels keep the distance the same on a scaled canvas.
const DRAG_THRESHOLD = 10;

const isTouchPress = ({ pointerType, button }) =>
  (pointerType === "touch" || pointerType === "pen") && button === 0;

// An update of the container replaces its controller, and an update that
// leaves nothing to scroll removes it, so it is read again for every move.
const getScrollController = (container) => {
  const controller = container?.destroyed
    ? undefined
    : container?.__routeGraphicsScrollController;
  return controller?.interactive ? controller : undefined;
};

/**
 * The scrolling containers a drag can move, innermost first. An element that
 * uses drags itself keeps them from the containers around it.
 */
const getScrollContainers = (pressPath = []) => {
  const containers = [];
  for (const displayObject of [...pressPath].reverse()) {
    if (isDragOwner(displayObject)) break;
    if (getScrollController(displayObject)) containers.push(displayObject);
  }
  return containers;
};

// The content follows the finger inside rotated and scaled parents too.
const toLocalDelta = (container, from, to) => {
  const start = container.toLocal(from);
  const end = container.toLocal(to);
  return { x: end.x - start.x, y: end.y - start.y };
};

const getScrollRange = (controller, axis) =>
  axis === "x"
    ? [controller.minScrollX, controller.scrollXOffset, controller.maxScrollX]
    : [controller.minScrollY, controller.scrollYOffset, 0];

/**
 * The innermost container that can still scroll the way the drag goes. When
 * all of them are at their end, the innermost one that scrolls along that
 * axis, so that dragging back moves it.
 */
const pickScrollContainer = (containers, from, to) => {
  const candidates = containers.filter(getScrollController).map((container) => {
    const delta = toLocalDelta(container, from, to);
    const axis = Math.abs(delta.x) > Math.abs(delta.y) ? "x" : "y";
    const [min, offset, max] = getScrollRange(
      getScrollController(container),
      axis,
    );
    return {
      container,
      hasRoom: delta[axis] > 0 ? offset < max : offset > min,
      overflows: min < max,
    };
  });

  return (
    candidates.find(({ hasRoom }) => hasRoom) ??
    candidates.find(({ overflows }) => overflows) ??
    candidates[0]
  )?.container;
};

/**
 * Let a finger or a pen scroll containers by dragging their content.
 *
 * This wraps the event boundary instead of listening on each container,
 * because a drag can end over any element. Once a press becomes a drag, the
 * pressed element gets the same `pointerupoutside` as when a pointer is
 * released elsewhere, and no element sees the rest of the drag. A mouse is
 * left alone: it has the wheel and the scrollbar.
 *
 * @param {Object} params
 * @param {import("pixi.js").EventBoundary} params.boundary
 * @param {HTMLCanvasElement} params.canvas
 * @returns {() => void} Stops touch scrolling
 */
export const installTouchScrolling = ({ boundary, canvas }) => {
  if (typeof boundary?.mapEvent !== "function") {
    return () => {};
  }

  const { mapEvent } = boundary;
  const passOn = (event) => mapEvent.call(boundary, event);
  // The presses that started in a scrolling container, by pointer id.
  const gestures = new Map();

  const startDrag = (gesture, event, container) => {
    gesture.isDragging = true;
    gesture.container = container;
    event.type = "pointerupoutside";
    // A move event has no button. The press being ended is the primary one.
    event.button = 0;
    passOn(event);
    // A container keeps its hover while the pointer is inside it. The finger
    // still is, but it no longer hovers anything.
    event.global.set(NaN, NaN);
    event.type = "pointerout";
    passOn(event);
  };

  const scrollTo = (gesture, x, y) => {
    const from = gesture.position;
    gesture.position = { x, y };

    const { container } = gesture;
    const controller = getScrollController(container);
    // With two fingers on one container, the first one moves it.
    const leader = [...gestures.values()].find(
      (other) => other.isDragging && other.container === container,
    );
    if (!controller || leader !== gesture) return;

    const delta = toLocalDelta(container, from, gesture.position);
    // A container scaled to zero has no local position.
    if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) return;

    controller.setScrollOffsets({
      x: controller.scrollXOffset + delta.x,
      y: controller.scrollYOffset + delta.y,
      source: "touch",
    });
  };

  const press = (event) => {
    gestures.delete(event.pointerId);
    passOn(event);
    if (!isTouchPress(event)) return;

    const { pressTargetsByButton } = boundary.trackingData(event.pointerId);
    const containers = getScrollContainers(pressTargetsByButton[event.button]);
    if (containers.length === 0) return;

    const { client, global } = event;
    const gesture = {
      containers,
      container: undefined,
      isDragging: false,
      startClient: { x: client.x, y: client.y },
      position: { x: global.x, y: global.y },
    };
    const draggedContainer = containers.find((container) =>
      [...gestures.values()].some((other) => other.container === container),
    );
    gestures.set(event.pointerId, gesture);
    // Another finger on a container that is being dragged presses nothing.
    if (draggedContainer) startDrag(gesture, event, draggedContainer);
  };

  const move = (gesture, event) => {
    const { x, y } = event.global;

    if (!gesture.isDragging) {
      const { startClient, position } = gesture;
      const distance = Math.hypot(
        event.client.x - startClient.x,
        event.client.y - startClient.y,
      );
      if (distance <= DRAG_THRESHOLD) {
        passOn(event);
        return;
      }

      const container = pickScrollContainer(
        gesture.containers,
        position,
        event.global,
      );
      // Start from where the drag began, so the content does not jump.
      const progress = DRAG_THRESHOLD / distance;
      gesture.position = {
        x: position.x + (x - position.x) * progress,
        y: position.y + (y - position.y) * progress,
      };
      startDrag(gesture, event, container);
    }

    scrollTo(gesture, x, y);
  };

  boundary.mapEvent = (event) => {
    if (event.type === "pointerdown") {
      press(event);
      return;
    }

    const gesture = gestures.get(event.pointerId);
    if (gesture && event.type === "pointermove") {
      move(gesture, event);
      return;
    }

    if (gesture && event.type.startsWith("pointerup")) {
      gestures.delete(event.pointerId);
    }
    if (!gesture?.isDragging) passOn(event);
  };

  // The browser takes the pointer away for its own gesture, or the page
  // captures it for another element.
  const endGesture = ({ pointerId }) => {
    gestures.delete(pointerId);
  };
  canvas.addEventListener("pointercancel", endGesture);
  canvas.addEventListener("lostpointercapture", endGesture);

  return () => {
    boundary.mapEvent = mapEvent;
    canvas.removeEventListener("pointercancel", endGesture);
    canvas.removeEventListener("lostpointercapture", endGesture);
  };
};
