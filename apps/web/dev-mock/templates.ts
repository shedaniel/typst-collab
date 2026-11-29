export interface MockTemplate { id: string; name: string; description: string; category: string; files: Record<string, string> }

export const TEMPLATES: MockTemplate[] = [
  {
    id: "blank", name: "Blank", description: "An empty page and a cursor.", category: "Basics",
    files: { "main.typ": "= Untitled\n\nStart writing here.\n" },
  },
  {
    id: "article", name: "Article", description: "Two-column paper with abstract, math and references.", category: "Academic",
    files: {
      "main.typ": `#set page(paper: "a4", margin: (x: 2cm, y: 2.2cm), numbering: "1")
#set text(font: "Libertinus Serif", size: 10.5pt)
#set par(justify: true, leading: 0.62em)
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")

#align(center)[
  #text(size: 19pt, weight: "bold")[A Short Study of Typeset Things] \\
  #v(4pt)
  Ada Lovelace #super[1], Grace Hopper #super[2] \\
  #text(size: 9pt, style: "italic")[#super[1]Analytical Engines Ltd. #super[2]Compiler Institute]
]

#v(6pt)
#block(inset: (x: 1.2cm))[
  *Abstract.* We investigate how readable documents emerge from plain text, a few rules and a fast compiler. Results are mildly surprising.
]

#show: columns.with(2, gutter: 14pt)

= Introduction
Typesetting is the art of arranging type. Modern systems let authors focus on #emph[content] while layout follows from small, composable rules.

$ integral_0^infinity e^(-x^2) dif x = sqrt(pi) / 2 $ <gauss>

As @gauss shows, even a classical integral looks calm on the page.

= Method
We set up the experiment as follows:
- Collect sources
- Compile on every keystroke
- Compare the output with a human reader

#figure(
  table(columns: 3, stroke: 0.4pt + gray, [*Run*], [*Pages*], [*Time*], [1], [4], [38 ms], [2], [5], [41 ms], [3], [5], [40 ms]),
  caption: [Compile times stay flat.],
)

= Conclusion
Fast feedback changes how people write.
`,
    },
  },
  {
    id: "report", name: "Report", description: "Title page, contents and chapters for longer documents.", category: "Academic",
    files: {
      "main.typ": `#import "chapters/intro.typ": intro
#set page(paper: "a4", margin: 2.5cm, numbering: "1", number-align: center)
#set text(font: "New Computer Modern", size: 11pt)
#set heading(numbering: "1.")
#show heading.where(level: 1): it => { pagebreak(weak: true); v(2cm); text(size: 22pt, it) ; v(0.6cm) }

#page(numbering: none)[
  #v(1fr)
  #text(size: 30pt, weight: "bold")[Quarterly Report] \\
  #v(0.4cm)
  #text(size: 14pt, fill: gray)[Operations and outlook]
  #v(1fr)
  #align(right)[#datetime.today().display("[month repr:long] [year]")]
]

#outline(indent: auto)

#intro

= Results
Revenue grew in every region. See the appendix for details.
`,
      "chapters/intro.typ": `= Introduction
This report summarises the quarter. It is split into chapters, each living in its own file under #raw("chapters/").

#lorem(60)
`,
    },
  },
  {
    id: "cv", name: "CV / Résumé", description: "A one-page résumé with a quiet sidebar rhythm.", category: "Personal",
    files: {
      "main.typ": `#set page(paper: "a4", margin: (x: 1.8cm, y: 1.6cm))
#set text(font: "Libertinus Serif", size: 10.5pt)
#show heading.where(level: 1): it => block(below: 0.5em)[#text(size: 11pt, tracking: 1.5pt, weight: "bold")[#upper(it.body)] #line(length: 100%, stroke: 0.5pt)]

#text(size: 24pt, weight: "bold")[Your Name] \\
#text(fill: gray)[Typographer · you\\@example.com · example.com]

= Experience
#grid(columns: (3.2cm, 1fr), row-gutter: 10pt,
  [2022 – now], [*Senior Designer*, Paperworks \\ Lead the typography team, shipping a house style used in 40 titles.],
  [2018 – 2022], [*Designer*, Quill & Co. \\ Layout, covers, and a lot of kerning.],
)

= Education
#grid(columns: (3.2cm, 1fr), [2014 – 2018], [*BA Visual Communication*, City University])

= Skills
Typst, InDesign, Python, calm opinions about ligatures.
`,
    },
  },
  {
    id: "letter", name: "Letter", description: "A formal letter with sender block and signature.", category: "Personal",
    files: {
      "main.typ": `#set page(paper: "a4", margin: (left: 3cm, right: 2.5cm, top: 3cm, bottom: 2.5cm))
#set text(font: "Libertinus Serif", size: 11pt)
#set par(justify: true)

#align(right)[
  Your Name \\ 1 Example Street \\ Springfield
]

#v(1.4cm)
Dear Ms. Reader,

#lorem(55)

#lorem(40)

Kind regards,

#v(1.2cm)
Your Name
`,
    },
  },
  {
    id: "slides", name: "Slides", description: "Landscape slides with a title, bullet and figure slide.", category: "Presentation",
    files: {
      "main.typ": `#set page(width: 25.4cm, height: 14.29cm, margin: 1.6cm, fill: rgb("#fbf8f1"))
#set text(font: "Libertinus Serif", size: 20pt)
#let slide(title, body) = { pagebreak(weak: true); text(size: 30pt, weight: "bold", fill: rgb("#1f6f7d"))[#title]; v(0.6cm); body }

#align(horizon)[
  #text(size: 44pt, weight: "bold")[A Calm Presentation] \\
  #v(0.3cm) #text(fill: gray)[Typst, in slides]
]

#slide("Why plain text")[
  - Diffs you can read
  - Fast compile, instant preview
  - Real-time collaboration
]

#slide("A figure")[
  $ sum_(k=1)^n k = (n(n+1)) / 2 $
]
`,
    },
  },
];
