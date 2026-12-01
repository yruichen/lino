# Release notes

Setext heading
==============

A paragraph with **bold**, *italic*, ~~strike~~, `code`, a [link](https://example.com "title"),
an autolink <https://example.com/path?a=1&b=2>, and a [reference link][ref].
Line ending with two spaces  
continues on a hard break. Escapes: \*not emphasis\*, 1\. not a list, file_name.txt.

[ref]: https://example.com/reference

> A quote with a list:
> - first
> - second
>
> > Nested quote.

1. One
2. Two
   - nested bullet
     with lazy continuation
   - [x] done task
   - [ ] open task
3. Three

    indented code block

```python
def greet(name: str) -> str:
    return f"Hello, {name}"  # comment with ``` backticks
```

~~~
tilde fence with ``` inside
~~~

Footnote reference[^1].

[^1]: The footnote text.

---

<details>
<summary>HTML block</summary>

Inner *Markdown* paragraph.
</details>

Inline <kbd>Ctrl</kbd> + <kbd>C</kbd> HTML.
