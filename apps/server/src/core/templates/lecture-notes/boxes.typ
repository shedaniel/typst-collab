// Numbered environments for notes: definition, theorem, example, remark, proof.
#let accent = rgb("#2563eb")

#let _env(kind, color, numbered: true) = (title: none, body) => {
  block(
    width: 100%,
    breakable: true,
    inset: (x: 11pt, y: 9pt),
    radius: 3pt,
    fill: color.lighten(92%),
    stroke: (left: 2.5pt + color),
    above: 1.1em,
    below: 1.1em,
  )[
    #if numbered { counter(kind).step() }
    #text(weight: "bold", fill: color.darken(15%))[
      #kind#if numbered [ #context counter(kind).display()]#if title != none [ (#title)]
    ]
    #h(0.5em)
    #body
  ]
}

#let definition = _env("Definition", accent)
#let theorem = _env("Theorem", rgb("#b45309"))
#let example = _env("Example", rgb("#047857"))
#let remark = _env("Remark", rgb("#6b7280"), numbered: false)

#let proof(body) = block(above: 0.8em, below: 1.1em)[
  _Proof._ #body #h(1fr) $square$
]
