// Layout for the report: cover page, front matter, chapter styling.
#let report(title: "", subtitle: "", author: "", date: none, body) = {
  set text(font: ("Libertinus Serif", "New Computer Modern"), size: 11pt, lang: "en")
  set par(justify: true, leading: 0.7em, spacing: 1.2em)
  set heading(numbering: "1.1")
  show link: set text(fill: rgb("#1d4ed8"))

  // Cover
  page(margin: 3cm, numbering: none)[
    #set align(left)
    #v(1fr)
    #line(length: 3cm, stroke: 3pt + rgb("#1d4ed8"))
    #v(0.8cm)
    #text(size: 34pt, weight: "bold")[#title]
    #v(0.4cm)
    #text(size: 15pt, fill: luma(90))[#subtitle]
    #v(1fr)
    #text(size: 13pt)[#author] \
    #if date != none [#text(fill: luma(90))[#date.display("[month repr:long] [day], [year]")]]
  ]

  // Front matter: roman page numbers
  set page(paper: "a4", margin: (x: 2.8cm, y: 3cm), numbering: "i", footer: context {
    align(center, text(size: 9pt, fill: luma(100), counter(page).display(page.numbering)))
  })
  counter(page).update(1)
  {
    show outline.entry.where(level: 1): set text(weight: "bold")
    outline(title: [Contents], indent: auto)
  }

  // Main matter: chapters start on a new page, arabic numbers
  show heading.where(level: 1): it => {
    pagebreak(weak: true)
    v(2cm)
    if it.numbering != none {
      text(size: 12pt, fill: luma(110))[Chapter #counter(heading).display()]
      v(-0.4em)
    }
    text(size: 24pt, weight: "bold", it.body)
    v(0.9cm)
  }
  show heading.where(level: 2): set block(above: 1.6em, below: 0.9em)
  pagebreak(weak: true)
  set page(numbering: "1")
  counter(page).update(1)

  body
}
