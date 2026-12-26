import {
  getTargetAnimations,
  getUpdateAnimations,
} from "../../../animations/planAnimations.js";
import { compilePortableGsapAnimation } from "../../../animations/timeline/index.js";
import { isDeepEqual } from "../../../../util/isDeepEqual.js";
import { isMovingElement } from "../../elementRenderState.js";
import { getContainerContentScale } from "./liveContainerScale.js";

const collectDescendants = (elements, result = new Map()) => {
  for (const element of elements ?? []) {
    result.set(element.id, element);
    collectDescendants(element.children, result);
  }
  return result;
};

const isMissingFilter = (prevElement, nextElement) =>
  (prevElement.filters ?? []).some(
    ({ id }) => !nextElement.filters?.some((filter) => filter.id === id),
  );

const getTimelineDescendantIds = (animation) =>
  Object.values(compilePortableGsapAnimation(animation).targetQueries)
    .flatMap((query) => query.elementIds ?? query.elementId ?? [])
    .filter((elementId) => elementId !== animation.targetId);

/**
 * Whether a container can draw its next content before its own update
 * animations run. The content has to wait for them when:
 * - an animated descendant moves into or out of the container. Its two copies
 *   share their animations, so the second copy runs them after the first;
 * - a portable GSAP timeline runs while the container's scale changes. It is
 *   not converted to another scale (see liveContainerScale.js), so its values
 *   are in the units of the content on screen;
 * - a portable GSAP timeline animates a descendant that the next state
 *   removes, replaces with another type, or leaves without one of its filters;
 * - a portable GSAP timeline animates a descendant that has animations of its
 *   own. Both can write the same property, so they run one after the other.
 * @param {Object} params
 * @param {Array|Map} params.animations
 * @param {Object} params.prevElement
 * @param {Object} params.nextElement
 * @param {Object} [params.renderContext]
 * @returns {boolean}
 */
export const canDrawContentBeforeUpdate = ({
  animations,
  prevElement,
  nextElement,
  renderContext,
}) => {
  const prevDescendants = collectDescendants(prevElement.children);
  const nextDescendants = collectDescendants(nextElement.children);
  const isAnimated = (id) => getTargetAnimations(animations, id).length > 0;

  const movesAnimatedDescendant = [
    ...prevDescendants.keys(),
    ...nextDescendants.keys(),
  ].some((id) => isAnimated(id) && isMovingElement(renderContext, id));
  if (movesAnimatedDescendant) return false;

  const timelines = getUpdateAnimations(animations, prevElement.id).filter(
    (animation) => animation.gsap,
  );
  if (timelines.length === 0) return true;

  if (
    !isDeepEqual(
      getContainerContentScale(prevElement),
      getContainerContentScale(nextElement),
    )
  ) {
    return false;
  }

  return timelines.flatMap(getTimelineDescendantIds).every((id) => {
    if (isAnimated(id)) return false;

    const prev = prevDescendants.get(id);
    const next = nextDescendants.get(id);
    return !prev || (next?.type === prev.type && !isMissingFilter(prev, next));
  });
};

/**
 * The descendants that differ between two states of a container.
 * @param {Object} prevElement
 * @param {Object} nextElement
 * @returns {Set<string>}
 */
export const getChangedDescendantIds = (prevElement, nextElement) => {
  const prevDescendants = collectDescendants(prevElement.children);
  const changedIds = new Set();

  for (const [id, element] of collectDescendants(nextElement.children)) {
    if (!isDeepEqual(prevDescendants.get(id), element)) changedIds.add(id);
  }

  return changedIds;
};
