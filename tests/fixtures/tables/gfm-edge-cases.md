# Table edge cases

| Left          | Center |      Right | Default  |
| :------------ | :----: | ---------: | -------- | --------------------------- |
| a             |   b    |          c | d        |
| missing cells |
| extra         | cells  |       here | yes      | hidden extra                |
| `code         | pipe`  | \| escaped | **bold** | [link](https://example.com) |

No leading or trailing pipes:

| a   | b   |
| --- | --- |
| 1   | 2   |

| Single column |
| ------------- |
| only          |

```
| not | a | table |
| --- | --- | --- |
```
