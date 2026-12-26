import {
  AnimatedSprite,
  Container,
  Sprite,
  Spritesheet,
  Text,
  TextStyle,
  Texture,
  getCanvasTexture,
} from "pixi.js";
import { getCharacterXPositionInATextObject } from "../../../util/getCharacterXPositionInATextObject";
import abortableSleep from "../../../util/abortableSleep";
import { toPixiTextStyle } from "../../../util/toPixiTextStyle.js";
import { applyTextDecoration } from "../../../util/applyTextDecoration.js";
import {
  applyTextPartTransform,
  isVerticalWritingMode,
} from "../text/verticalTextLayout.js";
import {
  getTextPartLeadingEdge,
  setTextPartText,
} from "../text/bidiTextLayout.js";
import { normalizeVolume } from "../../../util/normalizeVolume.js";
import {
  getSoftWipeEdgeWidth,
  getSoftWipeEasing,
  normalizeSoftWipeConfig,
} from "./softWipeConfig.js";
import {
  setupDebugMode,
  cleanupDebugMode,
} from "../animated-sprite/util/debugUtils.js";
import {
  normalizeAnimatedSpriteAtlas,
  normalizeAnimatedSpriteClips,
  normalizeAnimatedSpritePlayback,
  playbackFpsToAnimationSpeed,
  resolveAnimatedSpriteFrameTextures,
} from "../animated-sprite/animatedSpriteConfig.js";

const TEXT_REVEAL_RUNTIME = Symbol("textRevealRuntime");
const TEXT_REVEAL_SNAPSHOT = Symbol("textRevealSnapshot");
const TEXT_REVEAL_INDICATOR = Symbol("textRevealIndicator");
const TEXT_REVEAL_INDICATOR_PLAYBACK = Symbol("textRevealIndicatorPlayback");
const TEXT_REVEAL_PART = Symbol("textRevealPart");
const TEXT_REVEAL_INDICATOR_LINE = Symbol("textRevealIndicatorLine");
const TEXT_REVEAL_SOUND_ID_PREFIX = "__route_graphics_text_reveal_sound__";
// The shortest ramp that keeps the click of a cut 60 dB below the sound.
const TEXT_REVEAL_SOUND_STOP_FADE_MS = 5;
const DEFAULT_TEXT_REVEAL_SPEED = 50;
const MIN_TEXT_REVEAL_SPEED = 0;
const MAX_TEXT_REVEAL_SPEED = 100;
const MAX_ANIMATED_TEXT_REVEAL_SPEED = MAX_TEXT_REVEAL_SPEED - 1;
const MIN_TEXT_REVEAL_RATE = 10;
const MAX_TEXT_REVEAL_RATE = 120;
const TEXT_REVEAL_RATE_CURVE = 0.9;
const TYPEWRITER_MAX_TEXT_REVEAL_RATE = 360;
const TYPEWRITER_TEXT_REVEAL_RATE_CURVE = 1.2;
const TYPEWRITER_TARGET_STEP_MS = 20;
const DEFAULT_TEXT_REVEAL_INDICATOR_OFFSET_X = 16;
const DEFAULT_TEXT_REVEAL_INDICATOR_OFFSET_Y = 0;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const clampTextRevealSpeed = (speed = DEFAULT_TEXT_REVEAL_SPEED) => {
  if (typeof speed !== "number" || !Number.isFinite(speed)) {
    return DEFAULT_TEXT_REVEAL_SPEED;
  }

  return Math.max(
    MIN_TEXT_REVEAL_SPEED,
    Math.min(MAX_TEXT_REVEAL_SPEED, speed),
  );
};

export const isInstantTextRevealSpeed = (speed) =>
  clampTextRevealSpeed(speed) >= MAX_TEXT_REVEAL_SPEED;

const getEffectiveSpeed = (
  speed,
  { maxRate = MAX_TEXT_REVEAL_RATE, curve = TEXT_REVEAL_RATE_CURVE } = {},
) => {
  const clampedSpeed = Math.min(
    clampTextRevealSpeed(speed),
    MAX_ANIMATED_TEXT_REVEAL_SPEED,
  );
  const normalizedSpeed =
    MAX_ANIMATED_TEXT_REVEAL_SPEED > 0
      ? clampedSpeed / MAX_ANIMATED_TEXT_REVEAL_SPEED
      : 0;
  const curvedSpeed = normalizedSpeed ** curve;

  return MIN_TEXT_REVEAL_RATE * (maxRate / MIN_TEXT_REVEAL_RATE) ** curvedSpeed;
};

const getTypewriterEffectiveSpeed = (speed) =>
  getEffectiveSpeed(speed, {
    maxRate: TYPEWRITER_MAX_TEXT_REVEAL_RATE,
    curve: TYPEWRITER_TEXT_REVEAL_RATE_CURVE,
  });

const getTypewriterRevealStep = (effectiveSpeed) => {
  const singleCharacterDelay = 1000 / effectiveSpeed;

  if (
    singleCharacterDelay >= TYPEWRITER_TARGET_STEP_MS ||
    effectiveSpeed <= MAX_TEXT_REVEAL_RATE
  ) {
    return {
      stepDelay: Math.max(1, Math.floor(singleCharacterDelay)),
      charactersPerStep: 1,
    };
  }

  return {
    stepDelay: TYPEWRITER_TARGET_STEP_MS,
    charactersPerStep: Math.max(
      2,
      Math.round((effectiveSpeed * TYPEWRITER_TARGET_STEP_MS) / 1000),
    ),
  };
};

const getTextRevealSnapshotMode = (element) =>
  element?.revealEffect === "softWipe" ? "softWipe" : "typewriter";

const getInitialRevealedCharacters = (element) => {
  const value = element?.initialRevealedCharacters;

  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }

  return Math.max(0, Math.floor(value));
};

const getTextRevealCharacterCount = (element) =>
  (element?.content ?? []).reduce(
    (chunkTotal, chunk) =>
      chunkTotal +
      (chunk.lineParts ?? []).reduce(
        (partTotal, part) => partTotal + (part.text?.length ?? 0),
        0,
      ),
    0,
  );

const getTextRevealSoundId = (element) =>
  `${TEXT_REVEAL_SOUND_ID_PREFIX}:${element.id}`;

const isRevealSoundDebugEnabled = () =>
  globalThis.window?.RTGL_AUDIO_DEBUG === true ||
  globalThis.window?.RTGL_VT_DEBUG === true;

const debugRevealSound = (message, details = {}) => {
  if (!isRevealSoundDebugEnabled()) {
    return;
  }

  console.log(`[TextRevealSound] ${message}`, details);
};

const startTextRevealSound = ({ app, element }) => {
  const revealSound = element?.revealSound;

  if (!revealSound?.src) {
    return () => {};
  }

  if (!app?.audioStage) {
    debugRevealSound("skipped: audioStage unavailable", {
      elementId: element?.id,
      src: revealSound.src,
    });
    return () => {};
  }

  const soundId = getTextRevealSoundId(element);
  const volume = normalizeVolume(revealSound.volume, 100);
  let stopState = "active";

  debugRevealSound("start", {
    elementId: element.id,
    soundId,
    src: revealSound.src,
    loop: revealSound.loop ?? true,
    configuredVolume: revealSound.volume,
    normalizedVolume: volume,
  });

  app.audioStage.add({
    id: soundId,
    url: revealSound.src,
    loop: revealSound.loop ?? true,
    volume,
    stopFadeMs: TEXT_REVEAL_SOUND_STOP_FADE_MS,
  });
  app.audioStage.tick?.();
  debugRevealSound("registered", {
    elementId: element.id,
    soundId,
    directAudio: app.audioStage.getById?.(soundId) ?? null,
  });

  return ({ completed = false } = {}) => {
    if (stopState === "stopped") {
      return false;
    }

    if (stopState === "finishing" && completed) {
      return true;
    }

    const finishPlayback =
      stopState === "active" &&
      completed &&
      (revealSound.stopTiming ?? "loopEnd") === "loopEnd";
    debugRevealSound("stop", {
      elementId: element.id,
      soundId,
      src: revealSound.src,
      finishPlayback,
    });

    if (finishPlayback && typeof app.audioStage.finish === "function") {
      stopState = "finishing";
      app.audioStage.finish(soundId);
      return true;
    }

    stopState = "stopped";
    app.audioStage.remove(soundId);
    app.audioStage.tick?.();
    return false;
  };
};

const unregisterTextRevealRuntime = (container, cleanup) => {
  if (container?.[TEXT_REVEAL_RUNTIME] === cleanup) {
    delete container[TEXT_REVEAL_RUNTIME];
  }
};

export const shouldRenderTextRevealImmediately = (element) =>
  element?.revealEffect === "none" ||
  isInstantTextRevealSpeed(element?.speed ?? DEFAULT_TEXT_REVEAL_SPEED);

const isPromiseLike = (value) =>
  value !== null &&
  typeof value === "object" &&
  typeof value.then === "function";

const getIndicatorVisualKind = (visual = {}) =>
  visual.kind ??
  (visual.atlas !== undefined ||
  visual.clips !== undefined ||
  visual.playback !== undefined
    ? "spritesheet"
    : "image");

const hasSpritesheetIndicatorVisual = (element) =>
  ["revealing", "complete"].some(
    (stateName) =>
      getIndicatorVisualKind(element?.indicator?.[stateName]) ===
        "spritesheet" && Boolean(element?.indicator?.[stateName]?.src),
  );

const getIndicatorDebugElementId = (element) => `${element.id}-indicator`;

const applyIndicatorSize = (displayObject, visual, fallbackTexture) => {
  if (typeof visual?.width === "number") {
    displayObject.width = visual.width;
  } else if (fallbackTexture?.width) {
    displayObject.width = fallbackTexture.width;
  }

  if (typeof visual?.height === "number") {
    displayObject.height = visual.height;
  } else if (fallbackTexture?.height) {
    displayObject.height = fallbackTexture.height;
  }
};

const createImageIndicatorDisplay = (visual = {}) => {
  const texture = visual?.src ? Texture.from(visual.src) : Texture.EMPTY;
  const sprite = new Sprite(texture);

  applyIndicatorSize(sprite, visual, texture);

  return sprite;
};

const createSpritesheetIndicatorDisplay = (visual = {}, { app, element }) => {
  if (!visual?.src) {
    return createImageIndicatorDisplay(visual);
  }

  const atlas = normalizeAnimatedSpriteAtlas(visual.atlas);
  const clips = normalizeAnimatedSpriteClips(
    visual.clips,
    visual.atlas?.animations,
    visual.atlas?.meta,
    Object.keys(atlas.frames ?? {}),
  );
  const playback = normalizeAnimatedSpritePlayback({
    atlas,
    clips,
    playback: visual.playback,
  });

  return (async () => {
    const spriteSheet = new Spritesheet(Texture.from(visual.src), atlas);

    await spriteSheet.parse();

    const { frameTextures } = resolveAnimatedSpriteFrameTextures({
      spritesheet: spriteSheet,
      atlas,
      clips,
      playback,
    });
    const animatedSprite = new AnimatedSprite(
      frameTextures.length > 0 ? frameTextures : [Texture.EMPTY],
    );

    animatedSprite.animationSpeed = playbackFpsToAnimationSpeed(playback.fps);
    animatedSprite.loop = playback.loop;
    animatedSprite[TEXT_REVEAL_INDICATOR_PLAYBACK] = playback;
    applyIndicatorSize(animatedSprite, visual, frameTextures[0]);

    if (app?.debug) {
      setupDebugMode(
        animatedSprite,
        getIndicatorDebugElementId(element),
        app.debug,
        () => {
          if (typeof app.render === "function") {
            app.render();
          }
        },
      );
    }

    return animatedSprite;
  })();
};

const createIndicatorDisplay = (visual, options) => {
  if (getIndicatorVisualKind(visual) === "spritesheet") {
    return createSpritesheetIndicatorDisplay(visual, options);
  }

  return createImageIndicatorDisplay(visual);
};

const startIndicatorPlayback = (displayObject, app) => {
  if (
    displayObject instanceof AnimatedSprite &&
    !app?.debug &&
    displayObject[TEXT_REVEAL_INDICATOR_PLAYBACK]?.autoplay !== false
  ) {
    displayObject.play();
  }
};

const destroyIndicatorDisplay = (displayObject) => {
  if (!displayObject || displayObject.destroyed) {
    return;
  }

  cleanupDebugMode(displayObject);

  if (typeof displayObject.stop === "function") {
    displayObject.stop();
  }

  displayObject.destroy({ children: true });
};

const destroyIndicatorContainer = (indicatorContainer) => {
  const controller = indicatorContainer?.[TEXT_REVEAL_INDICATOR];

  if (controller) {
    for (const displayObject of controller.displays) {
      cleanupDebugMode(displayObject);
    }

    for (const displayObject of controller.displays) {
      if (displayObject?.parent !== indicatorContainer) {
        destroyIndicatorDisplay(displayObject);
      }
    }

    delete indicatorContainer[TEXT_REVEAL_INDICATOR];
  }

  indicatorContainer.destroy({ children: true });
};

const createIndicatorContainer = ({
  element,
  app,
  revealingDisplay,
  completeDisplay,
}) => {
  const indicatorContainer = new Container({
    label: getIndicatorDebugElementId(element),
  });
  const displays = new Set([revealingDisplay]);

  if (completeDisplay) {
    displays.add(completeDisplay);
  }

  indicatorContainer.addChild(revealingDisplay);
  indicatorContainer[TEXT_REVEAL_INDICATOR] = {
    displays,
    currentDisplay: revealingDisplay,
    completeDisplay,
    start() {
      startIndicatorPlayback(this.currentDisplay, app);
    },
    showComplete() {
      if (
        !this.completeDisplay ||
        this.currentDisplay === this.completeDisplay
      ) {
        return;
      }

      const previousDisplay = this.currentDisplay;

      if (previousDisplay?.parent === indicatorContainer) {
        indicatorContainer.removeChild(previousDisplay);
      }

      destroyIndicatorDisplay(previousDisplay);
      displays.delete(previousDisplay);

      this.currentDisplay = this.completeDisplay;
      indicatorContainer.addChild(this.completeDisplay);
      startIndicatorPlayback(this.completeDisplay, app);
    },
  };

  return indicatorContainer;
};

const createIndicatorSprite = (element, { app } = {}) => {
  const revealingVisual = element?.indicator?.revealing ?? {};
  const completeVisual = element?.indicator?.complete;
  const revealingDisplayResult = createIndicatorDisplay(revealingVisual, {
    app,
    element,
  });
  const completeDisplayResult =
    completeVisual?.src ||
    getIndicatorVisualKind(completeVisual) === "spritesheet"
      ? createIndicatorDisplay(completeVisual, { app, element })
      : null;
  const assemble = (revealingDisplay, completeDisplay) =>
    createIndicatorContainer({
      element,
      app,
      revealingDisplay,
      completeDisplay,
    });

  if (
    isPromiseLike(revealingDisplayResult) ||
    isPromiseLike(completeDisplayResult)
  ) {
    return Promise.all([revealingDisplayResult, completeDisplayResult]).then(
      ([revealingDisplay, completeDisplay]) =>
        assemble(revealingDisplay, completeDisplay),
    );
  }

  return assemble(revealingDisplayResult, completeDisplayResult);
};

const applyCompleteIndicator = (indicatorSprite) => {
  indicatorSprite?.[TEXT_REVEAL_INDICATOR]?.showComplete();
};

const getIndicatorOffsets = (element, stateName = "revealing") => {
  const visual = element?.indicator?.[stateName] ?? {};

  return {
    x:
      visual.offsetX ??
      element?.indicator?.offsetX ??
      DEFAULT_TEXT_REVEAL_INDICATOR_OFFSET_X,
    y:
      visual.offsetY ??
      element?.indicator?.offsetY ??
      DEFAULT_TEXT_REVEAL_INDICATOR_OFFSET_Y,
  };
};

const getIndicatorLineY = (indicatorSprite, chunk) => {
  if (!chunk) {
    return 0;
  }

  const lineHeight = Math.max(0, chunk.lineMaxHeight ?? 0);
  const indicatorHeight = Math.max(0, indicatorSprite?.height ?? 0);

  return chunk.y + Math.max(0, lineHeight - indicatorHeight);
};

// Where a left-to-right line starts. Without any text, that is where the
// first line would start.
const getLineStartX = (chunk, element) => {
  if (chunk) return chunk.inlineStartX ?? 0;
  if (!element || isVerticalWritingMode(element)) return 0;

  const width = Math.max(0, element.width ?? 0);

  if (element.textStyle?.align === "center") return Math.round(width / 2);
  if (element.textStyle?.align === "right") return width;

  return 0;
};

// In a vertical column the indicator follows the text downwards, centred on
// the column. `offsetX` keeps meaning "along the text" (down) and `offsetY`
// "towards the next column" (left for vertical-rl, right for vertical-lr).
const positionIndicatorForChunk = (
  indicatorSprite,
  chunk,
  indicatorOffsets,
  element,
) => {
  // Remembered for positionIndicatorAtCharacter, which is always called for
  // the line the indicator was last placed on.
  const rtl = chunk ? chunk.direction === "rtl" : element?.direction === "rtl";

  indicatorSprite[TEXT_REVEAL_INDICATOR_LINE] = { chunk };

  if (chunk?.vertical) {
    indicatorSprite.x =
      chunk.centerX -
      Math.max(0, indicatorSprite?.width ?? 0) / 2 +
      (chunk.blockDirection ?? -1) * indicatorOffsets.y;
    indicatorSprite.y = chunk.inlineStart + indicatorOffsets.x;
    return;
  }

  // A right-to-left line starts at its right end and the indicator runs
  // ahead of the text, to its left.
  if (rtl) {
    // Without any text the first line would start at the right edge.
    indicatorSprite.x =
      (chunk ? chunk.inlineStartX : Math.max(0, element.width ?? 0)) -
      Math.max(0, indicatorSprite?.width ?? 0) -
      indicatorOffsets.x;
  } else {
    indicatorSprite.x = getLineStartX(chunk, element) + indicatorOffsets.x;
  }

  indicatorSprite.y =
    getIndicatorLineY(indicatorSprite, chunk) + indicatorOffsets.y;
};

// Left edge of the text revealed so far on a right-to-left line. Parts are
// revealed in logical order, so everything before `part` is fully shown;
// several left-to-right runs in a row (two styled Latin words) put the
// newest one to the right of the older ones.
const getRevealedLineLeft = (indicatorSprite, textObject, part) => {
  const lineParts =
    indicatorSprite[TEXT_REVEAL_INDICATOR_LINE]?.chunk?.lineParts ?? [];
  const partIndex = lineParts.indexOf(part);
  let left = getTextPartLeadingEdge(textObject, part);

  for (let index = 0; index < partIndex; index++) {
    if ((lineParts[index].text ?? "").length > 0) {
      left = Math.min(left, Math.round(lineParts[index].x));
    }
  }

  return left;
};

const getVerticalPart = (textObject) => {
  const part = textObject?.[TEXT_REVEAL_PART];

  return typeof part?.inlineStart === "number" ? part : null;
};

// Where the revealed text of a vertical part ends, along its column.
const getVerticalTextEnd = (textObject, part, characterCount) => {
  if (characterCount <= 0) {
    return part.inlineStart;
  }

  if (part.atomic || characterCount >= part.text.length) {
    return part.inlineEnd;
  }

  return (
    part.inlineStart +
    getCharacterXPositionInATextObject(textObject, characterCount) -
    textObject.x
  );
};

const positionIndicatorAtCharacter = (
  indicatorSprite,
  textObject,
  characterIndex,
  indicatorOffsets,
) => {
  const verticalPart = getVerticalPart(textObject);

  if (verticalPart) {
    indicatorSprite.y =
      getVerticalTextEnd(textObject, verticalPart, characterIndex + 1) +
      indicatorOffsets.x;
    return;
  }

  const part = textObject?.[TEXT_REVEAL_PART];

  // Parts of a right-to-left element sit in fixed slots, and the indicator
  // leads the text on its left.
  if (part?.direction) {
    indicatorSprite.x =
      getRevealedLineLeft(indicatorSprite, textObject, part) -
      Math.max(0, indicatorSprite?.width ?? 0) -
      indicatorOffsets.x;
    return;
  }

  indicatorSprite.x =
    getCharacterXPositionInATextObject(textObject, characterIndex) +
    indicatorOffsets.x;
};

const positionIndicatorAtTextEnd = (
  indicatorSprite,
  lastTextObject,
  indicatorOffsets,
) => {
  if (!lastTextObject || lastTextObject.text.length === 0) {
    // Nothing is shown; the indicator stays at the start of its line, where
    // positionIndicatorForChunk put it.
    return;
  }

  positionIndicatorAtCharacter(
    indicatorSprite,
    lastTextObject,
    lastTextObject.text.length - 1,
    indicatorOffsets,
  );
};

const completeIndicatorAtTextEnd = (
  indicatorSprite,
  chunk,
  lastTextObject,
  element,
) => {
  applyCompleteIndicator(indicatorSprite);
  const indicatorOffsets = getIndicatorOffsets(element, "complete");
  positionIndicatorForChunk(indicatorSprite, chunk, indicatorOffsets, element);
  positionIndicatorAtTextEnd(indicatorSprite, lastTextObject, indicatorOffsets);
};

const registerTextRevealRuntime = (container, cleanup) => {
  if (container[TEXT_REVEAL_RUNTIME]) {
    const previousCleanup = container[TEXT_REVEAL_RUNTIME];

    delete container[TEXT_REVEAL_RUNTIME];
    previousCleanup();
  }

  container[TEXT_REVEAL_RUNTIME] = cleanup;
};

const getTextRevealSnapshot = (container) =>
  container?.[TEXT_REVEAL_SNAPSHOT] ?? null;

const setTextRevealSnapshot = (container, snapshot) => {
  if (!container) {
    return null;
  }

  if (!snapshot) {
    delete container[TEXT_REVEAL_SNAPSHOT];
    return null;
  }

  container[TEXT_REVEAL_SNAPSHOT] = snapshot;

  return snapshot;
};

const RESUMABLE_TEXT_REVEAL_MODES = new Set(["typewriter", "softWipe"]);

const getResumableTextRevealSnapshot = (container) => {
  const snapshot = getTextRevealSnapshot(container);

  if (
    !snapshot ||
    !RESUMABLE_TEXT_REVEAL_MODES.has(snapshot.mode) ||
    snapshot.completed === true
  ) {
    return null;
  }

  return snapshot;
};

export const canResumeTextReveal = (container) =>
  Boolean(getResumableTextRevealSnapshot(container));

export const clearTextRevealingContainer = (container) => {
  if (container[TEXT_REVEAL_RUNTIME]) {
    const cleanup = container[TEXT_REVEAL_RUNTIME];

    delete container[TEXT_REVEAL_RUNTIME];
    cleanup();
  }

  delete container[TEXT_REVEAL_SNAPSHOT];
  container.onRender = undefined;

  const children = container.removeChildren();

  children.forEach((child) => {
    if (child?.[TEXT_REVEAL_INDICATOR]) {
      destroyIndicatorContainer(child);
      return;
    }

    child.destroy({ children: true });
  });
};

const createPartObjects = (part, textValue = "", furiganaValue = "") => {
  const textStyle = new TextStyle(toPixiTextStyle(part.textStyle));
  const text = new Text({
    text: textValue,
    style: textStyle,
    x: Math.round(part.x),
    y: Math.round(part.y),
  });
  text[TEXT_REVEAL_PART] = part;
  applyTextPartTransform(text, part);
  setTextPartText(text, part, textValue);
  applyTextDecoration(
    text,
    part.textStyle,
    part.decorationRectangles ?? null,
    part.decorationLine ?? null,
  );

  let furiganaText = null;

  if (part.furigana) {
    const furiganaTextStyle = new TextStyle(
      toPixiTextStyle(part.furigana.textStyle),
    );

    furiganaText = new Text({
      text: furiganaValue,
      style: furiganaTextStyle,
      x: Math.round(part.furigana.x),
      y: Math.round(part.furigana.y),
    });
    applyTextDecoration(furiganaText, part.furigana.textStyle);
  }

  return { text, furiganaText };
};

const buildFullTextContent = (contentContainer, element) => {
  let lastTextObject = null;
  let lastChunk = null;
  let totalCharacters = 0;
  let maxLineHeight = 0;
  const lines = [];

  for (let chunkIndex = 0; chunkIndex < element.content.length; chunkIndex++) {
    const chunk = element.content[chunkIndex];
    const lineContainer = new Container({
      label: `${element.id}-line-${chunkIndex}`,
    });
    const lineObjects = [];
    let lineLastTextObject = null;
    let lineCharacterCount = 0;

    contentContainer.addChild(lineContainer);
    lastChunk = chunk;
    maxLineHeight = Math.max(maxLineHeight, chunk.lineMaxHeight ?? 0);

    for (let partIndex = 0; partIndex < chunk.lineParts.length; partIndex++) {
      const part = chunk.lineParts[partIndex];
      const { text, furiganaText } = createPartObjects(
        part,
        part.text,
        part.furigana?.text || "",
      );

      if (furiganaText) {
        lineContainer.addChild(furiganaText);
        lineObjects.push(furiganaText);
      }

      lineContainer.addChild(text);
      lineObjects.push(text);

      lastTextObject = text;
      lineLastTextObject = text;
      totalCharacters += part.text.length;
      lineCharacterCount += part.text.length;
    }

    if (lineObjects.length > 0) {
      const lineBounds = lineContainer.getLocalBounds();

      const vertical = chunk.vertical === true;

      lines.push({
        chunk,
        container: lineContainer,
        lastTextObject: lineLastTextObject,
        totalCharacters: lineCharacterCount,
        // A wipe travels along the text: across a line, or down a column.
        vertical,
        // A right-to-left line is wiped from its right end.
        reversed: !vertical && chunk.direction === "rtl",
        inlineSize: vertical ? lineBounds.height : lineBounds.width,
        blockSize: vertical ? lineBounds.width : lineBounds.height,
        bounds: {
          x: lineBounds.x,
          y: lineBounds.y,
          width: lineBounds.width,
          height: lineBounds.height,
        },
      });
    } else {
      lineContainer.destroy();
    }
  }

  return {
    lines,
    lastTextObject,
    lastChunk,
    totalCharacters,
    maxLineHeight,
    bounds: contentContainer.getLocalBounds(),
  };
};

const runNoneReveal = ({ contentContainer, indicatorSprite, element }) => {
  const { lastTextObject, lastChunk } = buildFullTextContent(
    contentContainer,
    element,
  );

  completeIndicatorAtTextEnd(
    indicatorSprite,
    lastChunk,
    lastTextObject,
    element,
  );
};

const runTypewriterPrefixReveal = ({
  contentContainer,
  indicatorSprite,
  element,
  revealedCharacters,
}) => {
  const indicatorOffsets = getIndicatorOffsets(element);
  const firstChunk = element.content[0] ?? null;
  const totalCharacters = getTextRevealCharacterCount(element);
  let remainingCharacters = Math.min(
    revealedCharacters,
    Math.max(0, totalCharacters),
  );
  let lastVisibleTextObject = null;
  let lastVisibleChunk = null;

  if (remainingCharacters <= 0) {
    positionIndicatorForChunk(
      indicatorSprite,
      firstChunk,
      indicatorOffsets,
      element,
    );
    return;
  }

  chunkLoop: for (
    let chunkIndex = 0;
    chunkIndex < element.content.length;
    chunkIndex++
  ) {
    const chunk = element.content[chunkIndex];

    for (let partIndex = 0; partIndex < chunk.lineParts.length; partIndex++) {
      const part = chunk.lineParts[partIndex];
      const prefilledCharacters = Math.min(
        part.text.length,
        remainingCharacters,
      );

      if (prefilledCharacters <= 0) {
        break chunkLoop;
      }

      const fullFurigana = part.furigana?.text || "";
      const furiganaLength = fullFurigana.length;
      const prefilledFuriganaLength =
        part.text.length > 0
          ? Math.round(
              (prefilledCharacters / part.text.length) * furiganaLength,
            )
          : 0;
      const { text, furiganaText } = createPartObjects(
        part,
        part.text.substring(0, prefilledCharacters),
        fullFurigana.substring(0, prefilledFuriganaLength),
      );

      if (furiganaText) {
        contentContainer.addChild(furiganaText);
      }

      contentContainer.addChild(text);
      lastVisibleTextObject = text;
      lastVisibleChunk = chunk;
      remainingCharacters -= prefilledCharacters;

      if (prefilledCharacters < part.text.length) {
        break chunkLoop;
      }
    }
  }

  if (lastVisibleChunk) {
    positionIndicatorForChunk(
      indicatorSprite,
      lastVisibleChunk,
      indicatorOffsets,
    );
    positionIndicatorAtTextEnd(
      indicatorSprite,
      lastVisibleTextObject,
      indicatorOffsets,
    );
  } else {
    positionIndicatorForChunk(
      indicatorSprite,
      firstChunk,
      indicatorOffsets,
      element,
    );
  }

  if (revealedCharacters >= totalCharacters) {
    completeIndicatorAtTextEnd(
      indicatorSprite,
      lastVisibleChunk ?? firstChunk,
      lastVisibleTextObject,
      element,
    );
  }
};

const runPausedInitialReveal = ({
  contentContainer,
  indicatorSprite,
  element,
}) => {
  const revealedCharacters = getInitialRevealedCharacters(element);

  if (revealedCharacters <= 0) {
    const indicatorOffsets = getIndicatorOffsets(element);
    const firstChunk = element.content[0] ?? null;

    positionIndicatorForChunk(
      indicatorSprite,
      firstChunk,
      indicatorOffsets,
      element,
    );
    return;
  }

  if (element.revealEffect === "softWipe") {
    runSoftWipePausedInitialReveal({
      contentContainer,
      indicatorSprite,
      element,
      revealedCharacters,
    });
  } else {
    runTypewriterPrefixReveal({
      contentContainer,
      indicatorSprite,
      element,
      revealedCharacters,
    });
  }
};

const runTypewriterReveal = async ({
  contentContainer,
  indicatorSprite,
  element,
  signal,
  startAtCharacter = 0,
  snapshot = null,
}) => {
  const effectiveSpeed = getTypewriterEffectiveSpeed(element.speed ?? 50);
  const indicatorOffsets = getIndicatorOffsets(element);
  const { stepDelay, charactersPerStep } =
    getTypewriterRevealStep(effectiveSpeed);
  const chunkDelay = Math.max(stepDelay, Math.floor(4000 / effectiveSpeed));
  let remainingStartCharacters = Math.max(0, Math.floor(startAtCharacter));
  let revealedAnyNewCharacters = false;
  let lastVisibleTextObject = null;
  let lastVisibleChunk = null;

  if (snapshot) {
    snapshot.revealedCharacters = remainingStartCharacters;
    snapshot.completed = false;
  }

  for (let chunkIndex = 0; chunkIndex < element.content.length; chunkIndex++) {
    if (signal?.aborted || contentContainer.destroyed) return false;

    const chunk = element.content[chunkIndex];
    let revealedNewCharactersInChunk = false;
    // A direction change or a vertical cell can split a single authored
    // segment. Carry the unused part of a reveal step across those runs.
    const paceAcrossParts = chunk.vertical || chunk.direction === "rtl";
    let charactersLeftInStep = charactersPerStep;

    positionIndicatorForChunk(indicatorSprite, chunk, indicatorOffsets);

    for (let partIndex = 0; partIndex < chunk.lineParts.length; partIndex++) {
      if (signal?.aborted || contentContainer.destroyed) return false;

      const part = chunk.lineParts[partIndex];
      const { text, furiganaText } = createPartObjects(part);

      if (furiganaText) {
        contentContainer.addChild(furiganaText);
      }

      contentContainer.addChild(text);

      const fullText = part.text;
      const fullFurigana = part.furigana?.text || "";

      if (fullText.length > 0) {
        lastVisibleTextObject = text;
        lastVisibleChunk = chunk;
      }
      const furiganaLength = fullFurigana.length;
      const prefilledCharacters = Math.min(
        fullText.length,
        remainingStartCharacters,
      );
      const prefilledFuriganaLength =
        fullText.length > 0
          ? Math.round((prefilledCharacters / fullText.length) * furiganaLength)
          : 0;

      setTextPartText(text, part, fullText.substring(0, prefilledCharacters));
      if (furiganaText) {
        furiganaText.text = fullFurigana.substring(0, prefilledFuriganaLength);
      }

      remainingStartCharacters -= prefilledCharacters;

      if (prefilledCharacters > 0) {
        positionIndicatorAtCharacter(
          indicatorSprite,
          text,
          prefilledCharacters - 1,
          indicatorOffsets,
        );
      }

      let charIndex = prefilledCharacters;
      if (!paceAcrossParts) charactersLeftInStep = charactersPerStep;

      while (charIndex < fullText.length) {
        if (signal?.aborted || contentContainer.destroyed) return false;

        // An atomic part is a single cell; never show half of it.
        const nextCharIndex = part.atomic
          ? fullText.length
          : Math.min(fullText.length, charIndex + charactersLeftInStep);
        const lastRevealedCharIndex = nextCharIndex - 1;

        setTextPartText(text, part, fullText.substring(0, nextCharIndex));
        positionIndicatorAtCharacter(
          indicatorSprite,
          text,
          lastRevealedCharIndex,
          indicatorOffsets,
        );
        revealedNewCharactersInChunk = true;
        revealedAnyNewCharacters = true;

        if (snapshot) {
          snapshot.revealedCharacters += nextCharIndex - charIndex;
        }

        if (furiganaText) {
          const furiganaProgress = Math.round(
            (nextCharIndex / fullText.length) * furiganaLength,
          );

          furiganaText.text = fullFurigana.substring(0, furiganaProgress);
        }

        charactersLeftInStep -= nextCharIndex - charIndex;
        charIndex = nextCharIndex;

        if (
          charactersLeftInStep <= 0 &&
          (charIndex < fullText.length ||
            (paceAcrossParts && partIndex < chunk.lineParts.length - 1))
        ) {
          await abortableSleep(stepDelay, signal);
          charactersLeftInStep = charactersPerStep;
        }
      }
    }

    if (
      chunkIndex < element.content.length - 1 &&
      revealedNewCharactersInChunk
    ) {
      await abortableSleep(chunkDelay, signal);
    }
  }

  if (revealedAnyNewCharacters) {
    await abortableSleep(stepDelay, signal);

    if (signal?.aborted || contentContainer.destroyed) return false;
  }

  completeIndicatorAtTextEnd(
    indicatorSprite,
    lastVisibleChunk,
    lastVisibleTextObject,
    element,
  );

  if (snapshot) {
    snapshot.completed = true;
  }

  return true;
};

const createSoftWipeLineTimings = ({
  lines,
  edgeWidth,
  baseDuration,
  softWipe,
}) => {
  const lineWeights = lines.map((line) => {
    const baseWeight = Math.max(1, line.totalCharacters);
    const tailFactor = 1 + edgeWidth / Math.max(1, line.inlineSize);

    return baseWeight * tailFactor;
  });
  const totalWeight = lineWeights.reduce((sum, weight) => sum + weight, 0);
  const timedLines = [];
  let nextStartTime = 0;
  let totalDuration = 0;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const weight = lineWeights[lineIndex];
    const duration =
      totalWeight > 0
        ? Math.max(1, (baseDuration * weight) / totalWeight)
        : baseDuration;
    const startTime = Math.max(0, nextStartTime);
    const endTime = startTime + duration;

    timedLines.push({
      ...lines[lineIndex],
      startTime,
      endTime,
      duration,
    });

    totalDuration = Math.max(totalDuration, endTime);
    nextStartTime =
      endTime - duration * softWipe.lineOverlap + softWipe.lineDelay;
  }

  return {
    timedLines,
    duration: Math.max(1, Math.ceil(totalDuration)),
  };
};

const getSoftWipeLineProgress = ({ currentTime, line, easing }) => {
  const rawProgress =
    line.duration > 0 ? (currentTime - line.startTime) / line.duration : 1;

  return easing(Math.max(0, Math.min(rawProgress, 1)));
};

const getInverseSoftWipeProgress = ({ progress, easingName }) => {
  const clampedProgress = clamp(progress, 0, 1);

  if (easingName === "easeOutCubic") {
    return 1 - Math.cbrt(1 - clampedProgress);
  }

  return clampedProgress;
};

const createSoftWipeInitialTimeline = ({
  timedLines,
  initialRevealedCharacters,
  softWipe,
  easingName,
}) => {
  let remainingCharacters = Math.max(0, Math.floor(initialRevealedCharacters));
  let reachedRevealBoundary = remainingCharacters <= 0;
  let nextStartTime = 0;
  let totalDuration = 0;

  const adjustedTimedLines = timedLines.map((line) => {
    const lineCharacters = Math.max(0, line.totalCharacters ?? 0);
    let rawInitialProgress = 0;
    let completedByInitialReveal = false;

    if (!reachedRevealBoundary && remainingCharacters > 0) {
      if (lineCharacters <= 0 || remainingCharacters >= lineCharacters) {
        remainingCharacters -= lineCharacters;
        rawInitialProgress = 1;
        completedByInitialReveal = true;
      } else {
        const easedProgress = remainingCharacters / lineCharacters;

        rawInitialProgress = getInverseSoftWipeProgress({
          progress: easedProgress,
          easingName,
        });
        remainingCharacters = 0;
        reachedRevealBoundary = true;
      }
    }

    if (completedByInitialReveal) {
      return {
        ...line,
        startTime: -line.duration,
        endTime: 0,
      };
    }

    reachedRevealBoundary = true;

    const startTime =
      rawInitialProgress > 0
        ? -rawInitialProgress * line.duration
        : Math.max(0, nextStartTime);
    const endTime = startTime + line.duration;

    totalDuration = Math.max(totalDuration, endTime);
    nextStartTime =
      endTime - line.duration * softWipe.lineOverlap + softWipe.lineDelay;

    return {
      ...line,
      startTime,
      endTime,
    };
  });

  return {
    timedLines: adjustedTimedLines,
    duration: Math.max(1, Math.ceil(totalDuration)),
  };
};

// Safe to call again, and after the content holding the masks was destroyed.
const destroySoftWipeLineMasks = (lineMasks) => {
  lineMasks.forEach((lineMask) => {
    if (!lineMask) {
      return;
    }

    const { line, sprite, texture } = lineMask;

    if (!line.container.destroyed && line.container.mask === sprite) {
      line.container.mask = null;
    }

    if (!sprite.destroyed) {
      sprite.parent?.removeChild(sprite);
      sprite.destroy();
    }

    if (!texture.destroyed) {
      texture.destroy(true);
    }
  });
};

const createSoftWipeLineMasks = ({
  contentContainer,
  timedLines,
  edgeWidth,
}) => {
  const lineMasks = timedLines.map((line) => {
    const canvas = document.createElement("canvas");

    canvas.width = Math.max(1, Math.ceil(line.inlineSize + edgeWidth));
    canvas.height = Math.max(1, Math.ceil(line.blockSize));

    const context = canvas.getContext("2d");

    if (!context) {
      return null;
    }

    const texture = getCanvasTexture(canvas);
    const sprite = new Sprite(texture);

    if (line.vertical) {
      // The mask is drawn as a horizontal wipe and turned a quarter
      // clockwise so it travels down the column.
      sprite.rotation = Math.PI / 2;
      sprite.x = Math.ceil(line.bounds.x + line.bounds.width);
      sprite.y = Math.floor(line.bounds.y - edgeWidth);
    } else if (line.reversed) {
      // The same mask, mirrored, so it travels from right to left.
      sprite.scale.x = -1;
      sprite.x = Math.ceil(line.bounds.x + line.bounds.width + edgeWidth);
      sprite.y = Math.floor(line.bounds.y);
    } else {
      sprite.x = Math.floor(line.bounds.x - edgeWidth);
      sprite.y = Math.floor(line.bounds.y);
    }
    line.container.mask = sprite;
    contentContainer.addChild(sprite);

    return {
      canvas,
      context,
      texture,
      sprite,
      line,
      edgeWidth,
    };
  });

  if (lineMasks.some((lineMask) => lineMask === null)) {
    destroySoftWipeLineMasks(lineMasks);
    return null;
  }

  return lineMasks;
};

const applySoftWipeFrame = ({
  timedLines,
  lineMasks,
  easing,
  indicatorSprite,
  indicatorOffsets,
  currentTime,
}) => {
  let activeLine = timedLines[0];
  let activeLineLeadingEdge = activeLine.vertical
    ? activeLine.bounds.y
    : activeLine.reversed
      ? activeLine.bounds.x + activeLine.bounds.width
      : activeLine.bounds.x;

  for (let lineIndex = 0; lineIndex < timedLines.length; lineIndex++) {
    const line = timedLines[lineIndex];
    const lineMask = lineMasks[lineIndex];
    const lineProgress = getSoftWipeLineProgress({
      currentTime,
      line,
      easing,
    });
    const { context, canvas, texture } = lineMask;

    context.clearRect(0, 0, canvas.width, canvas.height);

    if (lineProgress <= 0) {
      texture.source.update();
      continue;
    }

    const lineY = 0;
    const lineTravelDistance = line.inlineSize + lineMask.edgeWidth;
    const lineStart = lineMask.edgeWidth;
    const lineLeadingEdge = lineStart + lineProgress * lineTravelDistance;
    const hardEnd = Math.max(lineStart, lineLeadingEdge - lineMask.edgeWidth);

    if (hardEnd > lineStart) {
      context.fillStyle = "#ffffff";
      context.fillRect(
        lineStart,
        lineY,
        Math.min(hardEnd - lineStart, line.inlineSize),
        line.blockSize,
      );
    }

    const gradientStart = Math.max(
      lineStart,
      lineLeadingEdge - lineMask.edgeWidth,
    );
    const gradientEnd = Math.min(lineStart + line.inlineSize, lineLeadingEdge);

    if (gradientEnd > gradientStart) {
      const gradient = context.createLinearGradient(
        gradientStart,
        0,
        gradientEnd,
        0,
      );

      gradient.addColorStop(0, "rgba(255, 255, 255, 1)");
      gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
      context.fillStyle = gradient;
      context.fillRect(
        gradientStart,
        lineY,
        gradientEnd - gradientStart,
        line.blockSize,
      );
    }

    texture.source.update();
    activeLine = line;
    const travelled = Math.min(
      lineTravelDistance,
      Math.max(0, lineLeadingEdge - lineStart),
    );

    activeLineLeadingEdge = line.reversed
      ? line.bounds.x + line.bounds.width - travelled
      : (line.vertical ? line.bounds.y : line.bounds.x) + travelled;
  }

  positionIndicatorForChunk(
    indicatorSprite,
    activeLine.chunk,
    indicatorOffsets,
  );

  if (activeLine.vertical) {
    indicatorSprite.y = activeLineLeadingEdge + indicatorOffsets.x;
  } else if (activeLine.reversed) {
    indicatorSprite.x =
      activeLineLeadingEdge -
      Math.max(0, indicatorSprite?.width ?? 0) -
      indicatorOffsets.x;
  } else {
    indicatorSprite.x = activeLineLeadingEdge + indicatorOffsets.x;
  }
};

const runSoftWipePausedInitialReveal = ({
  contentContainer,
  indicatorSprite,
  element,
  revealedCharacters,
}) => {
  const indicatorOffsets = getIndicatorOffsets(element);
  const { lines, lastTextObject, lastChunk, totalCharacters, maxLineHeight } =
    buildFullTextContent(contentContainer, element);

  positionIndicatorForChunk(indicatorSprite, lastChunk, indicatorOffsets);

  if (
    lines.length === 0 ||
    totalCharacters === 0 ||
    revealedCharacters >= totalCharacters ||
    !lines.some((line) => line.bounds.width > 0 && line.bounds.height > 0) ||
    !globalThis.document
  ) {
    completeIndicatorAtTextEnd(
      indicatorSprite,
      lastChunk,
      lastTextObject,
      element,
    );
    return;
  }

  const softWipe = normalizeSoftWipeConfig(element.softWipe);
  const easing = getSoftWipeEasing(softWipe.easing);
  const edgeWidth = getSoftWipeEdgeWidth({ maxLineHeight, softWipe });
  const effectiveSpeed = getEffectiveSpeed(element.speed ?? 50);
  const baseDuration = Math.max(
    1,
    Math.round((totalCharacters / effectiveSpeed) * 1000),
  );
  const baseTimeline = createSoftWipeLineTimings({
    lines,
    edgeWidth,
    baseDuration,
    softWipe,
  });
  const { timedLines } = createSoftWipeInitialTimeline({
    timedLines: baseTimeline.timedLines,
    initialRevealedCharacters: revealedCharacters,
    softWipe,
    easingName: softWipe.easing,
  });

  const lineMasks = createSoftWipeLineMasks({
    contentContainer,
    timedLines,
    edgeWidth,
  });

  if (!lineMasks) {
    completeIndicatorAtTextEnd(
      indicatorSprite,
      lastChunk,
      lastTextObject,
      element,
    );
    return;
  }

  applySoftWipeFrame({
    timedLines,
    lineMasks,
    easing,
    indicatorSprite,
    indicatorOffsets,
    currentTime: 0,
  });
};

const runSoftWipeReveal = ({
  container,
  contentContainer,
  indicatorSprite,
  element,
  animationBus,
  completionTracker,
  app,
  snapshot,
}) => {
  const indicatorOffsets = getIndicatorOffsets(element);
  const effectiveSpeed = getEffectiveSpeed(element.speed ?? 50);
  const { lines, lastTextObject, lastChunk, totalCharacters, maxLineHeight } =
    buildFullTextContent(contentContainer, element);

  const initialRevealedCharacters = getInitialRevealedCharacters(element);

  positionIndicatorForChunk(indicatorSprite, lastChunk, indicatorOffsets);

  if (
    lines.length === 0 ||
    totalCharacters === 0 ||
    initialRevealedCharacters >= totalCharacters ||
    !lines.some((line) => line.bounds.width > 0 && line.bounds.height > 0) ||
    !globalThis.document ||
    !animationBus
  ) {
    completeIndicatorAtTextEnd(
      indicatorSprite,
      lastChunk,
      lastTextObject,
      element,
    );
    return false;
  }

  const softWipe = normalizeSoftWipeConfig(element.softWipe);
  const easing = getSoftWipeEasing(softWipe.easing);
  const edgeWidth = getSoftWipeEdgeWidth({ maxLineHeight, softWipe });
  const baseDuration = Math.max(
    1,
    Math.round((totalCharacters / effectiveSpeed) * 1000),
  );
  const baseTimeline = createSoftWipeLineTimings({
    lines,
    edgeWidth,
    baseDuration,
    softWipe,
  });
  const { timedLines, duration } = createSoftWipeInitialTimeline({
    timedLines: baseTimeline.timedLines,
    initialRevealedCharacters,
    softWipe,
    easingName: softWipe.easing,
  });
  const resumeTime = clamp(snapshot?.elapsedMs ?? 0, 0, duration);

  if (resumeTime >= duration) {
    completeIndicatorAtTextEnd(
      indicatorSprite,
      lastChunk,
      lastTextObject,
      element,
    );
    return false;
  }

  const stateVersion = completionTracker.getVersion();
  const animationId = `${element.id}-soft-wipe`;
  const lineMasks = createSoftWipeLineMasks({
    contentContainer,
    timedLines,
    edgeWidth,
  });

  if (!lineMasks) {
    completeIndicatorAtTextEnd(
      indicatorSprite,
      lastChunk,
      lastTextObject,
      element,
    );
    return false;
  }

  const applyFrameAt = (timelineTime) => {
    const currentTime = Math.min(duration, timelineTime);

    if (snapshot) {
      snapshot.elapsedMs = currentTime;
    }

    applySoftWipeFrame({
      timedLines,
      lineMasks,
      easing,
      indicatorSprite,
      indicatorOffsets,
      currentTime,
    });
  };

  // Show the resumed frame now, not only when the bus starts the animation.
  if (resumeTime > 0) {
    applyFrameAt(resumeTime);
  }

  let ended = false;
  const stopRevealSound = startTextRevealSound({ app, element });
  const releaseMasks = () => destroySoftWipeLineMasks(lineMasks);

  // Each render cancels the wipe. Like an aborted typewriter, a cancelled
  // wipe keeps its last frame until this container is resumed, restarted,
  // cleared or destroyed, so a delayed resume does not flash the full text.
  contentContainer.once("destroyed", releaseMasks);

  const end = (completed) => {
    if (ended) {
      return;
    }

    ended = true;

    const hasFinishingSound = stopRevealSound({ completed });

    if (!completed) {
      return;
    }

    if (!hasFinishingSound) {
      unregisterTextRevealRuntime(container, runtimeCleanup);
    }

    releaseMasks();
    completeIndicatorAtTextEnd(
      indicatorSprite,
      lastChunk,
      lastTextObject,
      element,
    );
  };

  const runtimeCleanup = () => {
    if (ended) {
      stopRevealSound();
    } else {
      animationBus.dispatch({
        type: "CANCEL",
        id: animationId,
      });
      end(false);
    }

    releaseMasks();
  };

  registerTextRevealRuntime(container, runtimeCleanup);
  completionTracker.track(stateVersion);

  animationBus.dispatch({
    type: "START",
    payload: {
      id: animationId,
      driver: "custom",
      duration,
      startTime: resumeTime,
      applyFrame: applyFrameAt,
      applyTargetState: () => {
        end(false);
      },
      onComplete: () => {
        if (snapshot) {
          snapshot.completed = true;
        }
        completionTracker.complete(stateVersion);
        end(true);
      },
      onCancel: () => {
        completionTracker.complete(stateVersion);
        end(false);
      },
      isValid: () =>
        Boolean(container) &&
        !container.destroyed &&
        !contentContainer.destroyed &&
        !indicatorSprite.destroyed,
    },
  });

  return true;
};

export const runTextReveal = async ({
  container,
  element,
  completionTracker,
  animationBus,
  zIndex,
  signal,
  app,
  playback = "autoplay",
  onLayoutMounted,
}) => {
  if (signal?.aborted || container.destroyed) {
    return;
  }

  const renderImmediately = shouldRenderTextRevealImmediately(element);
  const resumableSnapshot =
    playback === "resume" ? getResumableTextRevealSnapshot(container) : null;
  const initialRevealedCharacters = getInitialRevealedCharacters(element);

  if (
    playback === "resume" &&
    resumableSnapshot?.mode !== getTextRevealSnapshotMode(element)
  ) {
    return;
  }

  const indicatorSetupVersion = completionTracker?.getVersion?.();
  const shouldTrackIndicatorSetup = hasSpritesheetIndicatorVisual(element);
  let indicatorSetupTracked = false;
  const trackIndicatorSetup = () => {
    if (!shouldTrackIndicatorSetup || indicatorSetupTracked) {
      return;
    }

    completionTracker?.track?.(indicatorSetupVersion);
    indicatorSetupTracked = true;
  };
  const completeIndicatorSetup = () => {
    if (!indicatorSetupTracked) {
      return;
    }

    indicatorSetupTracked = false;
    completionTracker?.complete?.(indicatorSetupVersion);
  };

  trackIndicatorSetup();
  clearTextRevealingContainer(container);
  // Keep the reveal resumable while the indicator loads. A render in that
  // time then resumes it instead of skipping the emptied container.
  if (!renderImmediately) {
    setTextRevealSnapshot(
      container,
      resumableSnapshot ?? {
        mode: getTextRevealSnapshotMode(element),
        revealedCharacters: initialRevealedCharacters,
        completed: false,
      },
    );
  }
  container.zIndex = zIndex;

  const contentContainer = new Container({ label: `${element.id}-content` });
  let indicatorSprite;

  try {
    const indicatorSpriteResult = createIndicatorSprite(element, { app });
    indicatorSprite = isPromiseLike(indicatorSpriteResult)
      ? await indicatorSpriteResult
      : indicatorSpriteResult;

    if (signal?.aborted || container.destroyed) {
      destroyIndicatorContainer(indicatorSprite);
      completeIndicatorSetup();
      return;
    }

    container.addChild(contentContainer);
    container.addChild(indicatorSprite);
    indicatorSprite?.[TEXT_REVEAL_INDICATOR]?.start();
    if (playback === "paused-initial") {
      if (!renderImmediately) {
        setTextRevealSnapshot(container, {
          mode: getTextRevealSnapshotMode(element),
          revealedCharacters: initialRevealedCharacters,
          completed: false,
        });
      }

      if (renderImmediately) {
        setTextRevealSnapshot(container, {
          mode: "none",
          completed: true,
        });
        runNoneReveal({ contentContainer, indicatorSprite, element });
      } else {
        runPausedInitialReveal({ contentContainer, indicatorSprite, element });
      }
      onLayoutMounted?.();
      completeIndicatorSetup();
      return;
    }

    const stateVersion = completionTracker.getVersion();
    let completed = false;

    if (renderImmediately) {
      completionTracker.track(stateVersion);
      completeIndicatorSetup();
      setTextRevealSnapshot(container, {
        mode: "none",
        completed: true,
      });
      runNoneReveal({ contentContainer, indicatorSprite, element });
      onLayoutMounted?.();
      completed = true;
    } else if (element.revealEffect === "softWipe") {
      // A render cancels the running wipe. An unchanged later render resumes
      // it from the time the last frame showed.
      const snapshot = setTextRevealSnapshot(container, {
        mode: "softWipe",
        revealedCharacters: initialRevealedCharacters,
        elapsedMs:
          resumableSnapshot?.mode === "softWipe"
            ? (resumableSnapshot.elapsedMs ?? 0)
            : 0,
        completed: false,
      });

      const dispatched = runSoftWipeReveal({
        container,
        contentContainer,
        indicatorSprite,
        element,
        animationBus,
        completionTracker,
        app,
        snapshot,
      });
      onLayoutMounted?.();

      if (!dispatched && !signal?.aborted && !container.destroyed) {
        snapshot.completed = true;
        completionTracker.track(stateVersion);
        completeIndicatorSetup();
        completed = true;
      } else {
        completeIndicatorSetup();
        return;
      }
    } else {
      completionTracker.track(stateVersion);
      completeIndicatorSetup();
      const startAtCharacter =
        resumableSnapshot?.revealedCharacters ?? initialRevealedCharacters;
      const totalCharacters = getTextRevealCharacterCount(element);
      const nextSnapshot = setTextRevealSnapshot(container, {
        mode: "typewriter",
        revealedCharacters: startAtCharacter,
        completed: false,
      });
      const shouldPlayRevealSound = startAtCharacter < totalCharacters;
      const stopRevealSound = shouldPlayRevealSound
        ? startTextRevealSound({ app, element })
        : () => {};
      const cleanupRevealSound = ({
        completed: revealCompleted = false,
      } = {}) => {
        return stopRevealSound({ completed: revealCompleted });
      };

      if (shouldPlayRevealSound) {
        registerTextRevealRuntime(container, cleanupRevealSound);
      }

      try {
        const revealOperation = runTypewriterReveal({
          contentContainer,
          indicatorSprite,
          element,
          signal,
          startAtCharacter,
          snapshot: nextSnapshot,
        });
        onLayoutMounted?.();
        completed = await revealOperation;
      } finally {
        const hasFinishingSound = cleanupRevealSound({
          completed: completed && !signal?.aborted && !container.destroyed,
        });
        if (!hasFinishingSound) {
          unregisterTextRevealRuntime(container, cleanupRevealSound);
        }
      }
    }

    if (completed && !signal?.aborted && !container.destroyed) {
      completionTracker.complete(stateVersion);
    }
  } catch (error) {
    completeIndicatorSetup();

    if (
      indicatorSprite &&
      !indicatorSprite.destroyed &&
      !indicatorSprite.parent
    ) {
      destroyIndicatorContainer(indicatorSprite);
    }

    if (error?.name !== "AbortError" && !signal?.aborted) {
      throw error;
    }
  }
};
