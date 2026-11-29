#set document(title: "A Clear and Concise Title", author: "Ada Lovelace")
#set page(paper: "a4", margin: (x: 2.6cm, y: 2.8cm), numbering: "1")
#set text(font: ("New Computer Modern", "Libertinus Serif"), size: 11pt, lang: "en")
#set par(justify: true, leading: 0.62em, spacing: 1.1em)
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")
#set figure(gap: 0.9em)
#show heading: set block(above: 1.5em, below: 0.9em)
#show figure.caption: set text(size: 9.5pt)
#show link: set text(fill: rgb("#1d4ed8"))
#show ref: set text(fill: rgb("#1d4ed8"))

#align(center)[
  #block(text(size: 20pt, weight: "bold")[A Clear and Concise Title])
  #v(0.8em)
  #grid(
    columns: (1fr, 1fr),
    gutter: 1em,
    [*Ada Lovelace* \ Analytical Engine Institute \ #link("mailto:ada@example.org")],
    [*Charles Babbage* \ Difference Engine Lab \ #link("mailto:charles@example.org")],
  )
  #v(0.4em)
  #datetime.today().display("[month repr:long] [day], [year]")
]

#v(1em)
#pad(x: 1.5cm)[
  #set par(justify: true)
  #align(center)[*Abstract*]
  #v(-0.3em)
  We summarise the problem, the approach and the main result in a few sentences.
  A good abstract states what was done, why it matters and what was found, without
  citations or unexplained notation.

  *Keywords:* typesetting, collaboration, reproducibility
]
#v(0.6em)

= Introduction

Typst is a markup-based typesetting system. Text flows naturally, while
#raw("#set") and #raw("#show") rules control the appearance of the whole document @knuth1984.
This template shows the building blocks of a research article: numbered sections,
equations, figures, tables, code and citations.

= Method <sec:method>

Consider a function $f: RR -> RR$ with a Taylor expansion around $x_0$. The error
of the $n$-th order approximation satisfies

$ abs(f(x) - sum_(k=0)^n (f^((k))(x_0)) / k! (x - x_0)^k) <= M / (n+1)! abs(x - x_0)^(n+1), $ <eq:taylor>

where $M$ bounds the $(n+1)$-th derivative. @eq:taylor is the classical remainder
estimate; see @sec:results for numerical evidence.

== Algorithm

#figure(
  caption: [Pseudocode-style listing of the main loop.],
  align(left, block(
    width: 90%,
    inset: 10pt,
    radius: 4pt,
    fill: luma(245),
    ```python
    def solve(x, tol=1e-8):
        while error(x) > tol:
            x = step(x)
        return x
    ```,
  )),
) <fig:code>

= Results <sec:results>

#figure(
  caption: [Mean error over 100 runs (lower is better).],
  table(
    columns: (auto, 1fr, 1fr, 1fr),
    align: (left, center, center, center),
    stroke: none,
    table.hline(),
    table.header[*Method*][*n = 4*][*n = 8*][*n = 16*],
    table.hline(stroke: 0.5pt),
    [Baseline], [0.120], [0.045], [0.019],
    [Ours], [0.071], [0.012], [0.002],
    table.hline(),
  ),
) <tab:results>

@tab:results lists the measured errors and @fig:code the code that produced them.
Our method converges faster for every tested order.

= Conclusion

We presented a short template for scientific writing. Replace this text with your
own results, and manage references in #raw("refs.bib").

#bibliography("refs.bib", style: "ieee")
