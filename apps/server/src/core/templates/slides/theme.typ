// A small, dependency-free slide theme. Each slide is one page.
#let accent = rgb("#2563eb")
#let ink = rgb("#0f172a")

#let deck(title: "", author: "", date: "", body) = {
  set document(title: title, author: author)
  set page(
    paper: "presentation-16-9",
    margin: (x: 1.6cm, top: 2.2cm, bottom: 1.4cm),
    footer: context {
      set text(size: 10pt, fill: luma(130))
      if counter(page).get().first() > 1 [
        #author #h(1fr) #title #h(1fr) #counter(page).display() / #counter(page).final().first()
      ]
    },
  )
  set text(font: ("Libertinus Serif", "New Computer Modern"), size: 20pt, fill: ink, lang: "en")
  set par(leading: 0.6em, spacing: 0.9em)
  set list(marker: ([•], [–]), indent: 0.2em, body-indent: 0.6em)
  set enum(indent: 0.2em, body-indent: 0.6em)
  show raw: set text(size: 0.8em)
  show raw.where(block: true): it => block(width: 100%, fill: luma(244), inset: 12pt, radius: 4pt, it)
  show figure.caption: set text(size: 0.65em, fill: luma(100))
  body
}

#let slide(title: none, body) = {
  pagebreak(weak: true)
  if title != none {
    place(top + left, dx: 0cm, dy: -1.5cm, text(size: 28pt, weight: "bold", fill: accent, title))
    place(top + left, dy: -0.75cm, line(length: 100%, stroke: 1.2pt + accent.lighten(60%)))
  }
  body
}

#let title-slide(subtitle: none) = context {
  set page(margin: 0pt, fill: accent, footer: none)
  let info = (title: document.title, author: document.author.join(", "))
  align(horizon, pad(x: 2.2cm)[
    #set text(fill: white)
    #text(size: 38pt, weight: "bold", info.title)
    #if subtitle != none [#v(-0.2em) #text(size: 20pt, fill: white.transparentize(15%), subtitle)]
    #v(1.4cm)
    #text(size: 16pt, info.author)
  ])
}

#let section-slide(body) = {
  pagebreak(weak: true)
  set page(fill: ink, footer: none)
  align(horizon + left, text(size: 36pt, weight: "bold", fill: white, body))
}

#let end-slide(body) = {
  pagebreak(weak: true)
  set page(fill: accent, footer: none)
  align(center + horizon, text(size: 34pt, weight: "bold", fill: white, body))
}
