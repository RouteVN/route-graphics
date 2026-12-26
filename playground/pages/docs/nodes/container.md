---
template: docs-documentation
title: Container Node
tags: documentation
sidebarId: node-container
---

`container` groups child elements and optionally applies layout + clipping scroll behavior.

Try it in the [Playground](/playground/?template=container-layout).

## Used In

- `elements[]`

## Field Reference

| Field              | Type                                     | Required            | Default        | Notes                                                                                           |
| ------------------ | ---------------------------------------- | ------------------- | -------------- | ----------------------------------------------------------------------------------------------- |
| `id`               | string                                   | Yes                 | -              | Element id.                                                                                     |
| `type`             | string                                   | Yes                 | -              | Must be `container`.                                                                            |
| `x`                | number                                   | Yes (public schema) | `0` at runtime | Position before anchor transform.                                                               |
| `y`                | number                                   | Yes (public schema) | `0` at runtime | Position before anchor transform.                                                               |
| `width`            | number                                   | No                  | auto           | Derived from children if omitted.                                                               |
| `height`           | number                                   | No                  | auto           | Derived from children if omitted.                                                               |
| `anchorX`          | number                                   | No                  | `0`            | For containers, use `0`, `0.5`, or `1`.                                                         |
| `anchorY`          | number                                   | No                  | `0`            | For containers, use `0`, `0.5`, or `1`.                                                         |
| `originX`          | number                                   | No                  | anchor         | Transform origin X in pixels.                                                                   |
| `originY`          | number                                   | No                  | anchor         | Transform origin Y in pixels.                                                                   |
| `alpha`            | number                                   | No                  | `1`            | Opacity `0..1`.                                                                                 |
| `blur`             | object                                   | No                  | -              | Directional Gaussian blur applied to the whole subtree.                                         |
| `filters`          | array                                    | No                  | `[]`           | Ordered custom shader filters applied to the composed subtree.                                  |
| `children`         | array                                    | No                  | `[]`           | Any registered element plugin type can be nested.                                               |
| `direction`        | `absolute` \| `horizontal` \| `vertical` | No                  | `absolute`     | Auto-positioning for children in non-absolute modes.                                            |
| `readingDirection` | `ltr` \| `rtl`                           | No                  | `ltr`          | Side that `horizontal` and `vertical` layouts start from. `rtl` is for right-to-left languages. |
| `gapX`             | number                                   | No                  | `0`            | Horizontal spacing between children, and between wrapped columns.                               |
| `gapY`             | number                                   | No                  | `0`            | Vertical spacing between children, and between wrapped rows.                                    |
| `rotation`         | number                                   | No                  | `0`            | Degrees.                                                                                        |
| `scroll`           | boolean                                  | No                  | `false`        | Clips overflow and scrolls it by wheel, touch or pen. See [Scrolling](#scrolling).              |
| `scrollbar`        | object                                   | No                  | -              | Optional custom vertical scrollbar chrome for overflow.                                         |
| `hover`            | object                                   | No                  | -              | Hover event config. Supports `inheritToChildren`.                                               |
| `click`            | object                                   | No                  | -              | Click event config. Supports `inheritToChildren`.                                               |
| `rightClick`       | object                                   | No                  | -              | Right click event config. Supports `inheritToChildren`.                                         |
| `scrollUp`         | object                                   | No                  | -              | Wheel-up payload hook.                                                                          |
| `scrollDown`       | object                                   | No                  | -              | Wheel-down payload hook.                                                                        |

Container `filters` post-process the composed child surface after built-in
blur. See [Shaders](/docs/guides/shaders/) for the shader interface.

## Layout Behavior Notes

- `absolute`: child `x`/`y` are used as-is.
- `horizontal` / `vertical`: parser repositions children and can wrap by container `width`/`height` when provided and `scroll` is false.
- `readingDirection: rtl` lays a `horizontal` or `vertical` container out from its right edge. See [Right-To-Left Layout](#right-to-left-layout).
- `gapX` controls horizontal spacing. `gapY` controls vertical spacing. Legacy `gap` is not supported.
- Child nodes are parsed with the active parser plugin set.
- `scrollbar.vertical` renders on top of the viewport edge. It syncs with wheel and touch scrolling, thumb dragging, track clicks, and optional start/end buttons.
- `scrollUp` and `scrollDown` emit semantic wheel events. They are independent of `scroll: true`, which controls overflow clipping and content movement.

## Scrolling

`scroll: true` scrolls along an axis that has a fixed size, `width` or `height`, smaller than the content. Without a fixed size the container grows with its children and there is nothing to scroll.

- **Mouse**: the wheel, and the [scrollbar](#scrollbar-notes) if there is one. Dragging the content with a mouse does not scroll it.
- **Finger or pen**: drag the content. It follows the finger and stops when the finger lifts.

A press becomes a drag once the finger has moved more than 10 CSS pixels. A shorter press is a tap and clicks the element under it. A drag never clicks: the pressed element is released as if the finger had left it, and no element gets the rest of the gesture.

When several elements could use the same drag, it is decided by where the drag starts:

1. A `slider`, a `rect` with `drag`, an enabled `input` and the scrollbar keep it. The containers around them do not scroll.
2. Otherwise, the innermost scrolling container that can still move in the direction of the drag scrolls. In a horizontal row inside a vertical list, a sideways drag moves the row and an upward drag moves the list.
3. If all of them are at their end, the innermost one that scrolls along that axis takes it.

The chosen container keeps the drag until the finger lifts, also outside the container or the canvas. A second finger on a container that is being dragged does nothing until the first one lifts; it then takes over.

## Right-To-Left Layout

Set `readingDirection: rtl` for Arabic, Hebrew and other right-to-left languages, and for rows of vertical Japanese or Chinese text, whose columns are read from right to left. The children are laid out as the mirror image of the default layout inside the container's width:

- `horizontal`: the first child sits at the container's right edge and the row runs leftwards. Every wrapped row starts at the right again, so a row that is not full ends at the left.
- `vertical`: children still stack top to bottom. Narrower children line up on the container's right edge, and wrapped columns are added to the left.
- `absolute`: ignored. Children keep the `x` they were given.
- Children are moved, not flipped. Text keeps its own `direction`, so set `direction: rtl` on the text elements too.
- With a `width` wider than its content, the container keeps the free space on the left. Content wider than the container reaches past its left edge.
- `scroll: true`: a container that overflows horizontally starts at its right end and scrolls leftwards. `anchorToBottom` shows the left end. A vertical scrollbar overlays the left edge.
- The container's own `x`, `anchorX` and `width` are unchanged. To pin a right-to-left row to the right side of the screen, give it `anchorX: 1` or a `width`.

`readingDirection` is the layout counterpart of the [`direction`](/docs/nodes/text/) of a `text` element. A container's own `direction` is its layout axis.

## Blur

`blur` applies to the rendered output of the whole container subtree. It requires explicit horizontal and vertical axes.

| Field              | Type    | Required | Default | Notes                                             |
| ------------------ | ------- | -------- | ------- | ------------------------------------------------- |
| `x`                | number  | Yes      | -       | Horizontal blur strength in pixels.               |
| `y`                | number  | Yes      | -       | Vertical blur strength in pixels.                 |
| `quality`          | number  | No       | `4`     | Number of blur passes. Higher is smoother/slower. |
| `kernelSize`       | number  | No       | `5`     | One of `5`, `7`, `9`, `11`, `13`, `15`.           |
| `repeatEdgePixels` | boolean | No       | `false` | Clamp edge pixels instead of padding blur bounds. |

## Scrollbar Notes

- Custom scrollbar chrome is currently available for the vertical axis only.
- `scrollbar` is only used when `scroll: true` and the container actually overflows.
- `thickness` is the scrollbar width for the vertical axis.
- The scrollbar overlays the container's right edge, or its left edge with `readingDirection: rtl`; it does not reserve extra layout width.
- Clicking the track scrolls by one viewport page toward the click position.
- `startButton.step` and `endButton.step` control how many pixels each arrow/button press moves the content.
- `thumb.length` fixes the thumb height. If omitted, the thumb height is computed from the viewport/content ratio.

## Scrollbar Interface

`scrollbar.vertical` supports these fields:

| Field         | Type   | Required | Notes                                           |
| ------------- | ------ | -------- | ----------------------------------------------- |
| `thickness`   | number | Yes      | Width of the vertical scrollbar lane in pixels. |
| `track`       | object | Yes      | Track visuals. Must include `src`.              |
| `thumb`       | object | Yes      | Thumb visuals. Must include `src`.              |
| `startButton` | object | No       | Optional top button/arrow visuals.              |
| `endButton`   | object | No       | Optional bottom button/arrow visuals.           |

Each visual object supports:

| Field      | Type   | Required | Notes                      |
| ---------- | ------ | -------- | -------------------------- |
| `src`      | string | Yes      | Base image asset id.       |
| `hoverSrc` | string | No       | Image shown while hovered. |
| `pressSrc` | string | No       | Image shown while pressed. |

`thumb` also supports:

| Field    | Type   | Required | Notes                                                                                  |
| -------- | ------ | -------- | -------------------------------------------------------------------------------------- |
| `length` | number | No       | Fixed thumb height in pixels. When omitted, the runtime sizes the thumb automatically. |

`startButton` and `endButton` also support:

| Field  | Type   | Required | Notes                                                                    |
| ------ | ------ | -------- | ------------------------------------------------------------------------ |
| `size` | number | No       | Button height in pixels. Defaults to scrollbar `thickness` when omitted. |
| `step` | number | No       | Pixel distance scrolled when the button is clicked.                      |

## Emitted Events

| Event Name   | Fired When                | Payload Shape                               |
| ------------ | ------------------------- | ------------------------------------------- |
| `hover`      | pointer enters container  | `{ _event: { id }, ...hover.payload }`      |
| `click`      | pointer up                | `{ _event: { id }, ...click.payload }`      |
| `rightClick` | right click               | `{ _event: { id }, ...rightClick.payload }` |
| `scrollUp`   | wheel up over container   | `{ _event: { id }, ...scrollUp.payload }`   |
| `scrollDown` | wheel down over container | `{ _event: { id }, ...scrollDown.payload }` |

## Hover Inheritance

Set `hover.inheritToChildren: true` to apply hover visuals from the container to descendants that support hover state, such as `text`, `sprite`, and `slider`.

- This affects hover visuals, not child hover payloads or hover sounds.
- Child direct hover still works normally while the container hover is active.

Set `click.inheritToChildren: true` to apply pressed/click visuals from the container to descendants that support click state, such as `text` and `sprite`.

- This affects pressed visuals, not child click payloads or click sounds.
- Child direct click still works normally while the container pressed state is active.

Set `rightClick.inheritToChildren: true` to apply right-pressed visuals from the container to descendants that support right-click state, such as `text` and `sprite`.

- This affects right-click visuals, not child rightClick payloads or right-click sounds.
- Child direct right-click still works normally while the container right-pressed state is active.

## Example: Minimal Group

```yaml
elements:
  - id: hud
    type: container
    x: 40
    y: 40
    children:
      - id: hp-label
        type: text
        x: 0
        y: 0
        content: "HP"
```

## Example: Vertical Menu Layout

```yaml
elements:
  - id: menu
    type: container
    x: 120
    y: 120
    direction: vertical
    gapX: 10
    gapY: 10
    children:
      - id: btn-start
        type: rect
        width: 260
        height: 56
        fill: "0x2a2a2a"
      - id: btn-options
        type: rect
        width: 260
        height: 56
        fill: "0x2a2a2a"
      - id: btn-exit
        type: rect
        width: 260
        height: 56
        fill: "0x2a2a2a"
```

## Example: Right-To-Left Choice Row

The first choice sits at the right edge of the 900px row, and the row ends on the left.

```yaml
elements:
  - id: choices
    type: container
    x: 1180
    y: 520
    anchorX: 1
    width: 900
    direction: horizontal
    readingDirection: rtl
    gapX: 24
    children:
      - id: choice-1
        type: rect
        width: 260
        height: 56
        fill: "0x2a2a2a"
      - id: choice-2
        type: rect
        width: 260
        height: 56
        fill: "0x2a2a2a"
```

## Example: Japanese Vertical Menu

Vertical Japanese is read in columns from right to left. With `readingDirection: rtl` the first item is the rightmost column.

```yaml
elements:
  - id: menu
    type: container
    x: 1180
    y: 80
    anchorX: 1
    direction: horizontal
    readingDirection: rtl
    gapX: 32
    children:
      - id: menu-start
        type: text
        writingMode: vertical-rl
        content: "はじめから"
        textStyle:
          fontSize: 40
          fill: "#ffffff"
          fontFamily: NotoSansJP
      - id: menu-continue
        type: text
        writingMode: vertical-rl
        content: "つづきから"
        textStyle:
          fontSize: 40
          fill: "#ffffff"
          fontFamily: NotoSansJP
      - id: menu-settings
        type: text
        writingMode: vertical-rl
        content: "設定"
        textStyle:
          fontSize: 40
          fill: "#ffffff"
          fontFamily: NotoSansJP
```

## Example: Scrollable Container

```yaml
elements:
  - id: inventory
    type: container
    x: 760
    y: 80
    width: 420
    height: 560
    direction: vertical
    gapX: 8
    gapY: 8
    scroll: true
    scrollUp:
      payload:
        action: inventoryWheelUp
    scrollDown:
      payload:
        action: inventoryWheelDown
    children:
      - id: item-1
        type: text
        x: 0
        y: 0
        content: "Potion"
      - id: item-2
        type: text
        x: 0
        y: 0
        content: "Ether"
      - id: item-3
        type: text
        x: 0
        y: 0
        content: "Elixir"
```

## Example: Custom Vertical Scrollbar

```yaml
elements:
  - id: inventory
    type: container
    x: 760
    y: 80
    width: 420
    height: 560
    direction: vertical
    gapX: 8
    gapY: 8
    scroll: true
    scrollbar:
      vertical:
        thickness: 16
        track:
          src: scroll-track
          hoverSrc: scroll-track-hover
          pressSrc: scroll-track-press
        thumb:
          src: scroll-thumb
          hoverSrc: scroll-thumb-hover
          pressSrc: scroll-thumb-press
          length: 32
        startButton:
          src: scroll-arrow-up
          hoverSrc: scroll-arrow-up-hover
          pressSrc: scroll-arrow-up-press
          size: 16
          step: 24
        endButton:
          src: scroll-arrow-down
          hoverSrc: scroll-arrow-down-hover
          pressSrc: scroll-arrow-down-press
          size: 16
          step: 24
    children:
      - id: item-1
        type: text
        x: 0
        y: 0
        content: "Potion"
      - id: item-2
        type: text
        x: 0
        y: 0
        content: "Ether"
      - id: item-3
        type: text
        x: 0
        y: 0
        content: "Elixir"
      - id: item-4
        type: text
        x: 0
        y: 0
        content: "Phoenix Down"
      - id: item-5
        type: text
        x: 0
        y: 0
        content: "Antidote"
```
