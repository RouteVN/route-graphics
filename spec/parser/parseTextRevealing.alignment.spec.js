import { CanvasTextMetrics, TextStyle } from "pixi.js";
import { describe, expect, it } from "vitest";

import { parseTextRevealing } from "../../src/plugins/elements/text-revealing/parseTextRevealing.js";
import { toPixiTextStyle } from "../../src/util/toPixiTextStyle.js";

const BOX_WIDTH = 150;
const WRAPPED_TEXT =
  "Every line of a wrapped paragraph is lined up on its own inside the box.";

const parse = ({ align, ...overrides } = {}) =>
  parseTextRevealing({
    state: {
      id: "aligned-line",
      type: "text-revealing",
      x: 0,
      y: 0,
      width: BOX_WIDTH,
      content: [{ text: WRAPPED_TEXT }],
      ...overrides,
      textStyle: {
        fontSize: 8,
        breakWords: false,
        ...(align && { align }),
        ...overrides.textStyle,
      },
    },
  });

const measure = (text, textStyle) =>
  CanvasTextMetrics.measureText(
    text,
    new TextStyle({
      ...toPixiTextStyle(textStyle, { includeShadow: false }),
      wordWrap: false,
    }),
  ).width;

// The visible extent of a line, measured from what will be drawn.
const getLineExtent = ({ lineParts }) => {
  const visible = lineParts.filter((part) => part.text.trim().length > 0);

  return {
    left: visible[0].x,
    right: Math.max(
      ...visible.map(
        (part) => part.x + measure(part.text.trimEnd(), part.textStyle),
      ),
    ),
  };
};

const expectAligned = (element, align, boxWidth = element.width) => {
  for (const chunk of element.content) {
    const { left, right } = getLineExtent(chunk);

    expect(right - left).toBeLessThanOrEqual(boxWidth);
    expect(chunk.inlineStartX).toBe(left);
    if (align === "center") {
      expect(Math.abs(left - (boxWidth - right))).toBeLessThanOrEqual(2);
    } else {
      expect(Math.abs(boxWidth - right)).toBeLessThanOrEqual(1);
    }
  }
};

const variants = [
  ["wrapped text", {}],
  ["explicit line breaks", { content: [{ text: "One\nA longer one\nTwo" }] }],
  [
    "bold, italic and mixed sizes",
    {
      content: [
        { text: "A small start, " },
        {
          text: "then a bold middle ",
          textStyle: { fontWeight: "bold", fontSize: 14 },
        },
        { text: "and an italic end.", textStyle: { fontStyle: "italic" } },
      ],
    },
  ],
  [
    "values inserted between text",
    {
      content: [
        { text: "You have " },
        { text: 1250 },
        { text: " coins left in your pocket." },
      ],
    },
  ],
  [
    "letter spacing, a stroke and a shadow",
    {
      textStyle: {
        letterSpacing: 1,
        strokeColor: "black",
        strokeWidth: 3,
        shadow: { offsetX: 8, offsetY: 8 },
      },
    },
  ],
  [
    "wide characters",
    {
      content: [{ text: "静かな夜に、鐘が鳴る。遠くで犬が吠えた。" }],
      textStyle: { breakWords: true },
    },
  ],
];

describe("parseTextRevealing alignment", () => {
  describe.each(["center", "right"])("%s", (align) => {
    it.each(variants)("lines up every line of %s", (_name, overrides) => {
      const element = parse({ align, ...overrides });

      expect(element.width).toBe(BOX_WIDTH);
      expectAligned(element, align);
    });

    it("keeps the wrapping and the heights of left-aligned text", () => {
      const left = parse();
      const aligned = parse({ align });
      const getLines = (element) =>
        element.content.map(({ y, lineMaxHeight, lineParts }) => ({
          y,
          lineMaxHeight,
          text: lineParts.map((part) => part.text),
          partY: lineParts.map((part) => part.y),
        }));

      expect(left.content.length).toBeGreaterThan(2);
      expect(getLines(aligned)).toEqual(getLines(left));
      expect(aligned.height).toBe(left.height);
    });

    it("does not count the space before a wrapped word", () => {
      const element = parse({
        align,
        content: [
          { text: "Hello there, my old traveller    " },
          { text: "unforgettable", textStyle: { fontWeight: "bold" } },
        ],
      });

      expect(element.content).toHaveLength(2);
      expect(element.content[0].lineParts[0].text).toMatch(/\u00A0$/);
      expectAligned(element, align);
    });

    it("moves furigana together with its text", () => {
      const content = [
        { text: "The " },
        {
          text: "漢字",
          furigana: { text: "かんじ", textStyle: { fontSize: 5 } },
        },
      ];
      const [left] = parse({ content }).content;
      const [aligned] = parse({ align, content }).content;

      expect(aligned.inlineStartX).toBeGreaterThan(0);
      expect(aligned.lineParts[1].furigana.x - aligned.lineParts[1].x).toBe(
        left.lineParts[1].furigana.x - left.lineParts[1].x,
      );
      expect(aligned.lineParts[1].furigana.y).toBe(
        left.lineParts[1].furigana.y,
      );
    });

    it("lines up in the measured box when there is no width", () => {
      const element = parse({
        align,
        width: undefined,
        content: [{ text: "No width" }],
      });

      expectAligned(element, align, element.width);
    });

    it("starts a line that is wider than the box at the left edge", () => {
      const element = parse({
        align,
        width: 20,
        content: [{ text: "Unbreakable" }],
      });

      expect(element.content[0].lineParts[0].x).toBe(0);
    });
  });

  it("leaves left-aligned text and text without an alignment alone", () => {
    const element = parse();

    expect(parse({ align: "left" })).toEqual(element);
    for (const chunk of element.content) {
      expect(chunk).not.toHaveProperty("inlineStartX");
      expect(chunk.lineParts[0].x).toBe(0);
    }
  });

  it("aligns by the element, not by the style of one segment", () => {
    const content = [{ text: "Hello", textStyle: { align: "right" } }];

    expect(parse({ content }).content[0].lineParts[0].x).toBe(0);
  });

  it("keeps right-to-left lines where their own layout puts them", () => {
    const element = parse({
      align: "center",
      direction: "rtl",
      content: [{ text: "שלום" }],
    });
    const [{ inlineStartX, lineParts }] = element.content;

    expect(lineParts[0].x).toBeCloseTo((BOX_WIDTH - lineParts[0].width) / 2);
    expect(inlineStartX).toBeCloseTo(lineParts[0].x + lineParts[0].width);
  });
});
