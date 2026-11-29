#import "boxes.typ": *

#set document(title: "Linear Algebra — Lecture Notes", author: "Your Name")
#set page(
  paper: "a4",
  margin: (x: 2.4cm, top: 2.8cm, bottom: 2.4cm),
  numbering: "1",
  header: context {
    if counter(page).get().first() > 1 [
      #set text(size: 9pt, fill: luma(110))
      Linear Algebra #h(1fr) Lecture notes
      #v(-0.6em)
      #line(length: 100%, stroke: 0.4pt + luma(190))
    ]
  },
)
#set text(font: ("New Computer Modern", "Libertinus Serif"), size: 11pt, lang: "en")
#set par(justify: true, leading: 0.65em)
#set heading(numbering: "1.1")
#set math.equation(numbering: "(1)")
#show heading.where(level: 1): set text(size: 16pt)
#show heading: set block(above: 1.5em, below: 0.9em)

#align(center)[
  #text(size: 24pt, weight: "bold")[Linear Algebra]
  #v(-0.2em)
  #text(size: 12pt, fill: luma(100))[Lecture notes · Winter term · #datetime.today().display("[year]")]
]
#v(0.5em)
#outline(depth: 2, indent: auto)

= Vector spaces

#definition(title: "Vector space")[
  A *vector space* over a field $FF$ is a set $V$ with addition $V times V -> V$ and
  scalar multiplication $FF times V -> V$ satisfying the usual eight axioms.
]

#example[
  $RR^n$ with componentwise operations is a vector space over $RR$. So is the set of
  polynomials $P_n$ of degree at most $n$.
]

#theorem(title: "Dimension formula")[
  For subspaces $U, W$ of a finite-dimensional space,
  $ dim(U + W) = dim U + dim W - dim(U inter W). $ <eq:dim>
]

#proof[
  Choose a basis of $U inter W$, extend it to bases of $U$ and of $W$, and check that the
  union is a basis of $U + W$. Counting elements gives @eq:dim.
]

= Linear maps

#definition(title: "Kernel and image")[
  For a linear map $T: V -> W$ let $ker T = {v in V | T v = 0}$ and
  $im T = {T v | v in V}$.
]

#theorem(title: "Rank–nullity")[
  If $V$ is finite-dimensional, then $dim V = dim ker T + dim im T$.
]

#remark[
  The theorem explains why a square matrix is injective if and only if it is surjective.
]
