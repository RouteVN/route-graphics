import { renderElements } from "../renderElements.js";
import {
  getScrollingState,
  setupScrolling,
  removeScrolling,
} from "./util/scrollingUtils.js";
import {
  bindContainerInteractions,
  reapplyContainerInheritedHover,
  reapplyContainerInheritedPress,
  reapplyContainerInheritedRightPress,
} from "./util/bindContainerInteractions.js";
import { collectAllElementIds } from "../../../util/collectElementIds.js";
import { isDeepEqual } from "../../../util/isDeepEqual.js";
import {
  dispatchLiveAnimations,
  getLiveAnimations,
  getTargetAnimations,
} from "../../animations/planAnimations.js";
import { redrawKeepingAnimatedValues } from "../../animations/updateAnimationDispatch.js";
import {
  getBlurTargetState,
  hasBlurUpdateAnimation,
  syncBlurEffect,
} from "../util/blurEffect.js";
import {
  getShaderFilterTargetState,
  hasStaleShaderFilterProgressInTree,
  hasShaderProgressUpdateAnimation,
  prepareShaderFilterAnimationTargets,
  resetShaderFilterProgress,
  resizeShaderFilters,
  syncShaderFilters,
} from "../util/shaderFilterEffect.js";
import {
  applyElementPivot,
  applyElementTransform,
  getElementTransformTargetState,
} from "../util/transform.js";
import {
  moveRenderParent,
  setElementRenderState,
} from "../elementRenderState.js";
import {
  canDrawContentBeforeUpdate,
  getChangedDescendantIds,
} from "./util/contentBeforeUpdate.js";
import {
  getContainerChildAnimations,
  getContainerLiveScaleAnimations,
  getContainerLiveScaleFactor,
  getContainerLiveScaleTargetState,
  getContainerTweenStartScale,
  startsInfiniteUpdate,
} from "./util/liveContainerScale.js";
import { hasResumableTextRevealInTree } from "../text-revealing/resumableTree.js";

const collectDescendantTargetStates = (elements, result = new Map()) => {
  for (const element of elements ?? []) {
    result.set(element.id, element);
    collectDescendantTargetStates(element.children, result);
  }
  return result;
};

/**
 * Update container element (synchronous)
 * @typedef {import("../elementPlugin.js").UpdateElementOptions} UpdateElementOptions
 * @typedef {import("../elementPlugin.js").ElementPlugin} ElementPlugin
 * @param {UpdateElementOptions && {elementPlugins: ElementPlugin[]}} params
 */
export const updateContainer = ({
  app,
  parent,
  prevElement,
  nextElement,
  eventHandler,
  animations,
  animationBus,
  elementPlugins,
  renderContext,
  zIndex,
  completionTracker,
  signal,
  shaderTime,
  getShaderTime,
  deferRenderStateCommit,
  commitRenderState,
}) => {
  const containerElement = parent.children.find(
    (child) => child.label === prevElement.id,
  );

  if (!containerElement) return;

  containerElement.zIndex = zIndex;

  const { alpha } = nextElement;
  const shouldForceBlur = hasBlurUpdateAnimation(animations, prevElement.id);
  if (shouldForceBlur) {
    syncBlurEffect(containerElement, prevElement.blur, { force: true });
  }
  const shouldForceShaderProgress = hasShaderProgressUpdateAnimation(
    animations,
    prevElement.id,
  );
  if (shouldForceShaderProgress) {
    syncShaderFilters(containerElement, prevElement.filters, {
      width: prevElement.width,
      height: prevElement.height,
      force: true,
      animations,
      targetId: prevElement.id,
    });
  } else {
    resetShaderFilterProgress(containerElement);
  }
  prepareShaderFilterAnimationTargets({
    displayObject: containerElement,
    element: nextElement,
    animations,
    targetId: prevElement.id,
  });

  const didChange = !isDeepEqual(prevElement, nextElement);

  // The properties of the container itself, which its animations can tween.
  const applyOwnProperties = () => {
    if (!didChange) return;

    containerElement.label = nextElement.id;
    containerElement.alpha = alpha;
    containerElement.scale.x = 1;
    containerElement.scale.y = 1;
    applyElementTransform(containerElement, nextElement);
    syncBlurEffect(containerElement, nextElement.blur, {
      force: shouldForceBlur,
    });
    syncShaderFilters(containerElement, nextElement.filters, {
      width: nextElement.width,
      height: nextElement.height,
      force: shouldForceShaderProgress,
      animations,
      targetId: prevElement.id,
    });
  };

  // What the container shows: its viewport, its interactions and its children.
  const drawContent = () => {
    let childOperation;
    if (didChange) {
      const prevUsesViewport = prevElement.scroll || prevElement.anchorToBottom;
      const nextUsesViewport = nextElement.scroll || nextElement.anchorToBottom;
      const previousScrollState = nextUsesViewport
        ? getScrollingState({
            container: containerElement,
          })
        : null;

      if (prevUsesViewport !== nextUsesViewport) {
        if (nextUsesViewport) {
          setupScrolling({
            container: containerElement,
            element: nextElement,
            interactive: !!nextElement.scroll,
            allowViewportWithoutScroll: !!nextElement.anchorToBottom,
            previousState: previousScrollState,
          });
        } else {
          removeScrolling({
            container: containerElement,
          });
        }
      } else if (nextUsesViewport) {
        removeScrolling({
          container: containerElement,
        });
        setupScrolling({
          container: containerElement,
          element: nextElement,
          interactive: !!nextElement.scroll,
          allowViewportWithoutScroll: !!nextElement.anchorToBottom,
          previousState: previousScrollState,
        });
      }
      // Children registered on the container itself, because it did not
      // scroll when they rendered, now live in the new content container.
      moveRenderParent({
        renderContext,
        from: containerElement,
        to: containerElement.__routeGraphicsScrollController?.contentContainer,
      });

      bindContainerInteractions({
        app,
        container: containerElement,
        element: nextElement,
        eventHandler,
      });
    }

    // Check if children definition changed
    const childrenChanged = !isDeepEqual(
      prevElement.children,
      nextElement.children,
    );

    // Check if any animation targets a child element
    const childIds = collectAllElementIds({ children: nextElement.children });
    const hasChildAnimation = Array.from(childIds).some(
      (childId) => getTargetAnimations(animations, childId).length > 0,
    );
    const contentContainer = containerElement.children.find(
      (child) => child.label === `${nextElement.id}-content`,
    );
    const renderParent = contentContainer || containerElement;
    const hasChildShaderProgressReset = hasStaleShaderFilterProgressInTree({
      parent: renderParent,
      elements: nextElement.children,
      animations,
    });

    const hasChildRevealResume = hasResumableTextRevealInTree({
      parent: renderParent,
      elements: nextElement.children,
    });
    // Re-enter unchanged descendants whose old timers were aborted by render.
    if (
      childrenChanged ||
      hasChildAnimation ||
      hasChildShaderProgressReset ||
      hasChildRevealResume
    ) {
      childOperation = renderElements({
        app,
        parent: renderParent,
        nextComputedTree: nextElement.children,
        prevComputedTree: prevElement.children,
        eventHandler,
        elementPlugins,
        animations: getContainerChildAnimations(
          animations,
          nextElement,
          prevElement,
        ),
        animationBus,
        completionTracker,
        renderContext,
        signal,
        shaderTime,
        getShaderTime,
      });

      reapplyContainerInheritedHover({
        container: containerElement,
      });
      reapplyContainerInheritedPress({
        container: containerElement,
      });
      reapplyContainerInheritedRightPress({
        container: containerElement,
      });
    }

    return childOperation && typeof childOperation.then === "function"
      ? childOperation
      : undefined;
  };

  const commit = () => {
    if (signal?.aborted || containerElement.destroyed) return;
    setElementRenderState(containerElement, nextElement);
    commitRenderState?.(containerElement);
  };
  const commitAfter = (contentOperation) =>
    contentOperation ? contentOperation.then(commit) : commit();

  const updateElement = () => {
    applyOwnProperties();
    return commitAfter(drawContent());
  };

  const liveAnimations = getLiveAnimations(animations, prevElement.id);
  // Dispatching an animation that never ends renders the whole next state.
  const drawsNextStateFirst = startsInfiniteUpdate({
    animations,
    animationBus,
    targetId: prevElement.id,
  });
  // Any other animation plays over the next content, as a sprite's plays over
  // its next texture. The container's own properties, tweened or not, keep the
  // values on screen until the animations end.
  const drawsContentFirst =
    !drawsNextStateFirst &&
    liveAnimations.length > 0 &&
    canDrawContentBeforeUpdate({
      animations,
      prevElement,
      nextElement,
      renderContext,
    });
  const drawsNextGeometry = drawsNextStateFirst || drawsContentFirst;

  // Scale tweens are converted for the geometry on screen while they run.
  const liveScaleFactor = getContainerLiveScaleFactor(
    drawsNextGeometry ? nextElement : prevElement,
    nextElement,
  );
  // When the next geometry is drawn first, scale tweens still start from the
  // size on screen.
  const tweenStartScale = drawsNextGeometry
    ? getContainerTweenStartScale(containerElement, prevElement, nextElement)
    : undefined;

  let contentOperation;
  if (drawsContentFirst) {
    contentOperation = redrawKeepingAnimatedValues({
      element: containerElement,
      animations: liveAnimations,
      redraw: drawContent,
    });
    if (didChange) {
      if (tweenStartScale) {
        containerElement.scale.set(
          tweenStartScale.scaleX,
          tweenStartScale.scaleY,
        );
      }
      applyElementPivot(containerElement, nextElement, {
        baseScaleX: Math.sign(nextElement.scaleX ?? 1),
        baseScaleY: Math.sign(nextElement.scaleY ?? 1),
      });
      resizeShaderFilters(containerElement, nextElement);
    }
    // Hit tests read this snapshot, which describes the content on screen.
    // The renderer's own commit still waits for the animations.
    setElementRenderState(containerElement, nextElement);
  }

  const dispatched = dispatchLiveAnimations({
    animations: getContainerLiveScaleAnimations(
      animations,
      prevElement.id,
      liveScaleFactor,
      tweenStartScale,
    ),
    targetId: prevElement.id,
    animationBus,
    completionTracker,
    element: containerElement,
    targetState: {
      ...getElementTransformTargetState(nextElement, { alpha }),
      ...getContainerLiveScaleTargetState(nextElement, liveScaleFactor),
      ...getBlurTargetState(nextElement, {
        force: shouldForceBlur,
      }),
      ...getShaderFilterTargetState(nextElement, {
        force: shouldForceShaderProgress,
      }),
    },
    targetStates: collectDescendantTargetStates(nextElement.children),
    ...(drawsContentFirst
      ? {
          redrawnTargetIds: getChangedDescendantIds(prevElement, nextElement),
          onComplete: () => {
            applyOwnProperties();
            return commitAfter(contentOperation);
          },
          // The render that cancels the animations may leave this container
          // unchanged, so it has to reach its next state here.
          onCancel: () => {
            if (!containerElement.destroyed) applyOwnProperties();
          },
        }
      : { onComplete: updateElement }),
  });

  if (!dispatched) {
    // No animations, update immediately
    return updateElement();
  }

  deferRenderStateCommit?.();
  return contentOperation;
};
