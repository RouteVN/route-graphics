import { Container } from "pixi.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createAnimationBus } from "../../src/plugins/animations/animationBus.js";
import { parseElements } from "../../src/plugins/elements/parseElements.js";
import { createParserPlugin } from "../../src/plugins/elements/parserPlugin.js";
import { createRenderContext } from "../../src/plugins/elements/renderContext.js";
import { renderElements } from "../../src/plugins/elements/renderElements.js";
import { textRevealingPlugin } from "../../src/plugins/elements/text-revealing/index.js";
import { createCompletionTracker } from "../../src/util/completionTracker.js";

const BOX_WIDTH = 160;
const INDICATOR_OFFSET = 10;
const elementPlugins = [textRevealingPlugin];
const parserPlugins = elementPlugins.map(({ type, parse }) =>
  createParserPlugin({ type, parse }),
);

const createLine = (overrides = {}) => ({
  id: "line",
  type: "text-revealing",
  x: 40,
  y: 40,
  width: BOX_WIDTH,
  speed: 40,
  content: [
    { text: "Every wrapped line of this " },
    { text: "dialogue", textStyle: { fontWeight: "bold", fontSize: 14 } },
    { text: " text keeps its place, also over " },
    { text: "漢字", furigana: { text: "かんじ", textStyle: { fontSize: 5 } } },
    { text: "." },
  ],
  textStyle: { fontSize: 10, breakWords: false, align: "center" },
  indicator: {
    revealing: { src: "", width: 12, height: 12 },
    complete: { src: "", width: 12, height: 12 },
    offsetX: INDICATOR_OFFSET,
  },
  ...overrides,
});

const createRenderer = () => {
  const completionTracker = createCompletionTracker(() => {});
  const animationBus = createAnimationBus();
  const stage = new Container();
  let state = [];
  let controller;

  // A reveal keeps running after the render, so the render is not awaited.
  const render = (line, renderContext) => {
    const elements = parseElements({ JSONObject: [line], parserPlugins });

    controller?.abort();
    controller = new AbortController();
    completionTracker.reset(line.id);
    animationBus.cancelAll();
    void renderElements({
      app: {},
      parent: stage,
      prevComputedTree: state,
      nextComputedTree: elements,
      animations: [],
      elementPlugins,
      animationBus,
      completionTracker,
      eventHandler: () => {},
      renderContext,
      signal: controller.signal,
    });
    animationBus.flush();
    state = elements;

    return elements[0];
  };

  const getContent = () => stage.getChildByLabel("line-content", true);
  const getIndicator = () => stage.getChildByLabel("line-indicator", true);
  const getTexts = () => {
    const texts = [];
    const visit = (node) => {
      if (typeof node.text === "string") texts.push(node);
      else node.children.forEach(visit);
    };

    visit(getContent());

    return texts;
  };

  return { render, animationBus, getContent, getIndicator, getTexts };
};

const getPartPositions = (element) =>
  element.content.flatMap(({ lineParts }) =>
    lineParts.flatMap((part) =>
      part.furigana ? [part.furigana.x, part.x] : [part.x],
    ),
  );

describe("aligned text-revealing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe.each(["center", "right"])("%s", (align) => {
    const textStyle = { ...createLine().textStyle, align };

    it("types every character where it will stay", async () => {
      const renderer = createRenderer();
      const element = renderer.render(createLine({ textStyle }));
      const positions = getPartPositions(element);
      const shownCharacters = new Set();

      expect(element.content.length).toBeGreaterThan(2);
      expect(element.content.every((line) => line.inlineStartX > 0)).toBe(true);

      for (let step = 0; step < 400; step++) {
        const texts = renderer.getTexts();

        expect(texts.map((text) => text.x)).toEqual(
          positions.slice(0, texts.length),
        );
        shownCharacters.add(texts.map((text) => text.text).join(""));
        await vi.advanceTimersByTimeAsync(20);
      }

      expect(shownCharacters.size).toBeGreaterThan(50);
      expect(renderer.getTexts()).toHaveLength(positions.length);
    });

    it.each(["typewriter", "none"])(
      "keeps the indicator after the text with %s",
      async (revealEffect) => {
        const getIndicatorOffset = async (overrides) => {
          const renderer = createRenderer();
          const { content } = renderer.render(
            createLine({ revealEffect, ...overrides }),
          );

          await vi.advanceTimersByTimeAsync(20000);

          return renderer.getIndicator().x - (content.at(-1).inlineStartX ?? 0);
        };

        expect(await getIndicatorOffset({ textStyle })).toBe(
          await getIndicatorOffset({
            textStyle: { ...textStyle, align: "left" },
          }),
        );
      },
    );

    it("resumes in place when the same state renders again", async () => {
      const renderer = createRenderer();
      const element = renderer.render(createLine({ textStyle }));
      const positions = getPartPositions(element);

      await vi.advanceTimersByTimeAsync(1500);
      const reached = renderer.getTexts().map(({ text, x }) => ({ text, x }));
      const indicatorX = renderer.getIndicator().x;

      expect(reached.length).toBeGreaterThan(1);
      expect(reached.length).toBeLessThan(positions.length);

      renderer.render(createLine({ textStyle }));
      const resumed = renderer.getTexts().map(({ text, x }) => ({ text, x }));

      // A resumed reveal may already show its next character.
      expect(resumed.map(({ x }) => x)).toEqual(reached.map(({ x }) => x));
      expect(resumed.at(-1).text.startsWith(reached.at(-1).text)).toBe(true);
      expect(Math.abs(renderer.getIndicator().x - indicatorX)).toBeLessThan(30);

      await vi.advanceTimersByTimeAsync(20000);
      expect(renderer.getTexts().map((text) => text.x)).toEqual(positions);
    });

    it.each(["typewriter", "softWipe"])(
      "shows already revealed characters in place with %s",
      (revealEffect) => {
        const renderer = createRenderer();
        const element = renderer.render(
          createLine({
            textStyle,
            revealEffect,
            initialRevealedCharacters: 30,
          }),
          createRenderContext({ suppressAnimations: true }),
        );
        const texts = renderer.getTexts();

        expect(texts.map((text) => text.x)).toEqual(
          getPartPositions(element).slice(0, texts.length),
        );
        expect(renderer.getIndicator().x).toBeGreaterThan(
          element.content[1].inlineStartX,
        );
      },
    );

    it("wipes each line from its own start", () => {
      const wipe = (overrides) => {
        const renderer = createRenderer();
        const element = renderer.render(
          createLine({ revealEffect: "softWipe", ...overrides }),
        );
        const getMaskPositions = () =>
          renderer
            .getContent()
            .children.filter((child) => child.label?.startsWith("line-line-"))
            .map((line) => line.mask.x);

        renderer.animationBus.tick(1);

        return {
          renderer,
          element,
          maskPositions: getMaskPositions(),
          indicatorX: renderer.getIndicator().x,
        };
      };
      const left = wipe({ textStyle: { ...textStyle, align: "left" } });
      const aligned = wipe({ textStyle });
      const lineStarts = aligned.element.content.map(
        (line) => line.inlineStartX,
      );

      expect(aligned.maskPositions).toEqual(
        left.maskPositions.map((x, index) => x + lineStarts[index]),
      );
      expect(aligned.indicatorX).toBeCloseTo(left.indicatorX + lineStarts[0]);

      aligned.renderer.animationBus.tick(60000);
      expect(aligned.renderer.getTexts().map((text) => text.x)).toEqual(
        getPartPositions(aligned.element),
      );
    });

    it("waits where the text would start when there is none", async () => {
      const renderer = createRenderer();

      renderer.render(createLine({ textStyle, content: [{ text: "" }] }));
      await vi.advanceTimersByTimeAsync(1000);

      expect(renderer.getIndicator().x).toBe(
        (align === "center" ? BOX_WIDTH / 2 : BOX_WIDTH) + INDICATOR_OFFSET,
      );
    });
  });

  it("moves text that is already shown when the alignment changes", async () => {
    const renderer = createRenderer();
    const line = createLine({ revealEffect: "none" });
    const lineStarts = {};

    for (const align of ["left", "center", "right"]) {
      renderer.render({ ...line, textStyle: { ...line.textStyle, align } });
      await vi.advanceTimersByTimeAsync(10);
      lineStarts[align] = renderer.getTexts()[0].x;
    }

    expect(lineStarts.left).toBe(0);
    expect(lineStarts.center).toBeGreaterThan(0);
    expect(lineStarts.right).toBeGreaterThan(lineStarts.center);
  });

  it("keeps the indicator of vertical text without content in place", async () => {
    const renderer = createRenderer();

    renderer.render(
      createLine({
        writingMode: "vertical-rl",
        height: 300,
        content: [{ text: "" }],
      }),
    );
    await vi.advanceTimersByTimeAsync(1000);

    expect(renderer.getIndicator().x).toBe(INDICATOR_OFFSET);
  });
});
