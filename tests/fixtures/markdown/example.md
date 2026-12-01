---
title: Lino feature tour
author: Lino
tags: [markdown, math, diagrams]
---

# Lino feature tour

This document exercises everything the editor renders. Click into any element to see its Markdown source; click away to see it rendered again. Press **⌘/** to switch the whole document between writing and source mode.

[TOC]

## Inline formatting

Plain text with **bold** (⌘B), *italic* (⌘I), ***bold italic***, ~~strikethrough~~ (⇧⌘X) and `inline code` (⌘E).

Extended syntax: ==highlighted text== (⇧⌘H), H~2~O for subscript (⌃⌘-) and x^2^ for superscript (⌃⌘=).

Select any words to bring up the floating format toolbar. ⇧⌘\ clears formatting from the selection.

Escaped characters stay literal: \*not italic\*, \`not code\`, 1\. not a list.

A hard line break ends this line\
and this one continues on the next.

## Headings

Use ⌘1 to ⌘6 for heading levels and ⌘0 to turn a heading back into a paragraph.

### Third level

#### Fourth level

##### Fifth level

###### Sixth level

Setext heading, level one
=========================

Setext heading, level two
-------------------------

## Links and references

- Inline link: [Lino on GitHub](https://github.com/yruichen/lino "Project home") (⌘K, edit with ⌥⌘K)
- Autolink: <https://commonmark.org>
- Reference link: [the CommonMark spec][spec]
- Collapsed reference: [GFM][]
- Link to a heading in this document: [jump to Tables](#tables)

[spec]: https://spec.commonmark.org/ "CommonMark Spec"
[GFM]: https://github.github.com/gfm/

## Lists

Bullet list (⇧⌘8), with nesting via ⌘] and ⌘[:

- First level
  - Second level
    - Third level
  - Back to second
- Another first-level item

Ordered list (⇧⌘7):

1. Write the draft
2. Read it aloud
3. Cut a third of it

An ordered list may start anywhere:

7. Seventh
8. Eighth

Task list (⇧⌘9; toggle with ⇧⌘L or by clicking the box):

- [x] Ship the sidebar
- [x] Polish the editing area
- [ ] Write the release notes
  - [ ] Nested task

## Quotes

> A blockquote (⇧⌘B) can hold several paragraphs.
>
> It can also contain **formatting**, `code` and lists:
>
> - one
> - two
>
> > And quotes can nest.

## Code

Fenced code with syntax highlighting (⇧⌘K inserts a block, ⌥⌘L changes the language):

```rust
use std::collections::HashMap;

fn word_count(text: &str) -> HashMap<&str, usize> {
    let mut counts = HashMap::new();
    for word in text.split_whitespace() {
        *counts.entry(word).or_insert(0) += 1;
    }
    counts
}
```

```typescript
type Mode = 'visual' | 'source';
export function toggle(mode: Mode): Mode {
  return mode === 'visual' ? 'source' : 'visual';
}
```

```python
def fib(n: int) -> int:
    return n if n < 2 else fib(n - 1) + fib(n - 2)
```

```json
{ "theme": "paper", "font_size": 17, "spell_check": true }
```

A block in an unknown language stays plain text:

```unknownlang
nothing here is highlighted
```

Indented code block:

    four spaces of indentation
    make this a code block too

## Tables

Insert a table with ⌥⌘T. Click a cell to edit it; Tab and Shift-Tab move between cells, and Tab in the last cell adds a row.

| Feature    | Shortcut | Status |     Notes |
| :--------- | :------: | :----- | --------: |
| Bold       |    ⌘B    | Done   |    inline |
| Table      |   ⌥⌘T    | Done   | GFM pipes |
| `code`     |    ⌘E    | Done   |  monospace |
| Escaped \| |    —     | Done   |   literal |
| Math $a^2$ |   ⌃⌘M    | Done   |     KaTeX |

## Math

Inline math (⌃⌘M): the identity $e^{i\pi} + 1 = 0$, and a fraction $\frac{a}{b}$ inside a sentence. A price like $5 and $6 is not math.

Display math (⇧⌘M):

$$
\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

$$
\begin{aligned}
\nabla \cdot \mathbf{E} &= \frac{\rho}{\varepsilon_0} \\
\nabla \times \mathbf{B} &= \mu_0 \mathbf{J} + \mu_0 \varepsilon_0 \frac{\partial \mathbf{E}}{\partial t}
\end{aligned}
$$

## Diagrams

Mermaid diagrams render from fenced blocks (⌥⌘M):

```mermaid
flowchart LR
  A[Open file] --> B{Edited?}
  B -->|yes| C[Save]
  B -->|no| D[Close]
  C --> D
```

```mermaid
sequenceDiagram
  participant Editor
  participant Rust
  Editor->>Rust: changes (revision 4)
  Rust-->>Editor: accepted
  Editor->>Rust: save revision 4
  Rust-->>Editor: saved
```

## Images

A remote image asks before loading. Drag a local image into the document, or press ⇧⌘I, to import one; right-click an image for zoom and properties.

![A placeholder landscape](https://picsum.photos/seed/lino/800/400 "Remote image with a caption")

## Footnotes

Footnotes are muted references[^note] that jump to their definition (⌃⌘R), and you can insert one with ⌥⌘R.[^second]

[^note]: This is the footnote text. Click the reference marker to jump here.
[^second]: A second footnote, with `code` and **formatting**.

## HTML

Safe inline HTML renders in place: press <kbd>⌘</kbd> + <kbd>S</kbd> to save, <mark>marked text</mark>, <u>underlined</u>, H<sub>2</sub>O, E = mc<sup>2</sup> and <abbr title="Graphical Processing Unit">GPU</abbr>.

<details>
<summary>Click to expand an HTML details block</summary>

Hidden content inside a details element.

</details>

<div align="center">
  <strong>Centered HTML block</strong>
</div>

Scripts never run; this stays as visible source:

<script>alert('blocked')</script>

## Unicode and mixed scripts

中文排版：标点、行距与字重都应和谐。日本語のテキスト。한국어 문장. Emoji: 👩🏽‍💻 🎉 🇨🇦. Right-to-left: مرحبا بالعالم.

## Rules

Three dashes make a horizontal rule (⌥⌘J):

---

## Things to try

- **⌘F** finds text, with case, whole-word and regular-expression options and replace.
- **⌘/** switches between writing and source mode without losing undo history.
- **⌘Z / ⇧⌘Z** undo and redo every edit above, including table and task changes.
- **⇧⌘P** opens the command palette: focus mode, typewriter mode, the outline and every insert command.
- **⌘P** quick-opens files; **⌘= / ⌘-** zoom the text.
