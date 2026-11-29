#let course = "MATH 201 — Calculus II"
#let assignment = "Problem Set 3"
#let student = "Your Name"

#set document(title: assignment + " — " + course, author: student)
#set page(
  paper: "us-letter",
  margin: (x: 2.2cm, y: 2.4cm),
  header: [
    #set text(size: 9.5pt, fill: luma(90))
    #course #h(1fr) #student
    #v(-0.6em)
    #line(length: 100%, stroke: 0.4pt + luma(180))
  ],
  footer: context align(center, text(size: 9pt, fill: luma(110))[Page #counter(page).display() of #counter(page).final().first()]),
)
#set text(font: ("New Computer Modern", "Libertinus Serif"), size: 11pt, lang: "en")
#set par(justify: true)

#let problem(points: none, body) = {
  counter("problem").step()
  block(above: 1.4em, below: 0.8em, width: 100%, breakable: false)[
    #text(weight: "bold")[Problem #context counter("problem").display()]
    #if points != none [#h(0.4em) #text(fill: luma(110))[(#points points)]]
    #v(0.2em)
    #body
  ]
}
#let solution(body) = block(
  width: 100%,
  inset: (left: 12pt, y: 4pt),
  stroke: (left: 2pt + rgb("#2563eb")),
  above: 0.4em,
)[#text(fill: rgb("#1e3a8a"), weight: "bold")[Solution.] #body]

#align(center)[
  #text(size: 17pt, weight: "bold")[#assignment]
  #v(-0.3em)
  #text(fill: luma(90))[#course · due #datetime.today().display("[month repr:long] [day]")]
]
#v(0.6em)

#problem(points: 10)[
  Evaluate the integral $ integral_0^1 x e^(x^2) dif x. $
]
#solution[
  Substitute $u = x^2$, so $dif u = 2 x dif x$:
  $ integral_0^1 x e^(x^2) dif x = 1/2 integral_0^1 e^u dif u = (e - 1) / 2. $
]

#problem(points: 15)[
  Determine whether the series $sum_(n=1)^infinity 1/(n^2 + n)$ converges and, if so, find its sum.
]
#solution[
  Partial fractions give $1/(n(n+1)) = 1/n - 1/(n+1)$, so the series telescopes:
  $ sum_(n=1)^N (1/n - 1/(n+1)) = 1 - 1/(N+1) -> 1. $
]

#problem(points: 10)[
  State and prove the mean value theorem for integrals.
]
#solution[
  _Write your solution here._
]
