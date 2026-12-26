const OWNS_DRAG = Symbol.for("routeGraphics.ownsDrag");

/**
 * Mark a display object that uses drags itself, such as a slider. A drag that
 * starts on it then does not scroll the containers around it.
 * @param {import("pixi.js").Container} displayObject
 * @param {boolean} ownsDrag
 */
export const setOwnsDrag = (displayObject, ownsDrag) => {
  displayObject[OWNS_DRAG] = ownsDrag;
};

export const isDragOwner = (displayObject) => displayObject[OWNS_DRAG] === true;
