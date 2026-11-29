#import "theme.typ": *

#show: deck.with(title: "Presentation title", author: "Your Name", date: datetime.today().display("[month repr:long] [day], [year]"))

#title-slide(subtitle: "A short subtitle that sets the scene")

#slide(title: "Agenda")[
  #set text(size: 22pt)
  + Motivation
  + Approach
  + Results
  + Next steps
]

#slide(title: "Motivation")[
  - Slides are just pages: every `#slide` call starts a new one
  - Use *bold*, _emphasis_ and `raw` text as usual
  - Lists scale with the page, so keep them short
    - Nested items are one tab away
  - The theme lives in `theme.typ`; tweak colors there
]

#slide(title: "Approach")[
  #grid(
    columns: (1fr, 1fr),
    column-gutter: 1.2em,
    [
      Two columns are a plain `grid`:

      - text on the left
      - a figure on the right
    ],
    figure(
      caption: [Simple diagram built from shapes],
      {
        set align(center + horizon)
        stack(
          dir: ltr,
          spacing: 8pt,
          rect(width: 2.2cm, height: 1.2cm, radius: 4pt, fill: accent.lighten(80%), stroke: accent)[#align(center + horizon)[Input]],
          text(size: 18pt)[→],
          rect(width: 2.2cm, height: 1.2cm, radius: 4pt, fill: accent, stroke: accent)[#align(center + horizon)[#text(fill: white)[Model]]],
          text(size: 18pt)[→],
          rect(width: 2.2cm, height: 1.2cm, radius: 4pt, fill: accent.lighten(80%), stroke: accent)[#align(center + horizon)[Output]],
        )
      },
    ),
  )
]

#slide(title: "Results")[
  #align(center)[
    #table(
      columns: (auto, auto, auto),
      align: center,
      inset: 9pt,
      stroke: (x: none, y: 0.6pt + luma(190)),
      table.header[*Method*][*Accuracy*][*Time (s)*],
      [Baseline], [81.2%], [12.4],
      [Ours], [*89.7%*], [*4.1*],
    )
  ]
  #v(0.6em)
  The key identity: $ e^(i pi) + 1 = 0 $
]

#section-slide[Details]

#slide(title: "Code")[
  ```typ
  #slide(title: "Hello")[
    Content goes here.
  ]
  ```
]

#slide(title: "Next steps")[
  - Replace this text with your own
  - Add images with `#image("figure.png")` after uploading them
  - Export to PDF from the top bar
]

#end-slide[Thank you! Questions?]
