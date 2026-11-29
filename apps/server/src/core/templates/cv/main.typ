#let accent = rgb("#2563eb")
#let muted = luma(110)

#set document(title: "Curriculum Vitae", author: "Alex Morgan")
#set page(paper: "a4", margin: (x: 1.6cm, y: 1.5cm))
#set text(font: ("Libertinus Serif", "New Computer Modern"), size: 10.5pt, lang: "en")
#set par(leading: 0.55em, spacing: 0.9em)
#show link: set text(fill: accent)

#let section(title) = {
  v(0.7em)
  text(weight: "bold", size: 11pt, fill: accent, upper(title))
  v(-0.5em)
  line(length: 100%, stroke: 0.6pt + accent)
  v(0.2em)
}

#let entry(title, where: none, when: none, body) = grid(
  columns: (1fr, auto),
  row-gutter: 0.35em,
  [*#title*#if where != none [ #h(0.3em) #text(fill: muted)[— #where]]],
  align(right, text(fill: muted, when)),
  grid.cell(colspan: 2, body),
)

// Header
#grid(
  columns: (1fr, auto),
  align: (left, right),
  [
    #text(size: 26pt, weight: "bold")[Alex Morgan] \
    #text(size: 12pt, fill: muted)[Senior Software Engineer]
  ],
  [
    alex\@example.com \
    +1 555 0100 \
    #link("https://github.com/example")[github.com/example] \
    Berlin, Germany
  ],
)

#section("Profile")
Engineer with eight years of experience building reliable, user-focused web platforms.
Comfortable across the stack, with a bias for simple designs and thorough documentation.

#section("Experience")
#entry("Senior Software Engineer", where: "Acme Cloud", when: "2021 – present")[
  - Led a team of five rebuilding the collaboration backend; p95 latency down 60%.
  - Introduced typed APIs end to end, cutting production incidents in half.
  - Mentored four engineers into senior roles.
]
#v(0.4em)
#entry("Software Engineer", where: "Globex", when: "2017 – 2021")[
  - Built the real-time notification service used by two million people.
  - Migrated the monolith to a service-oriented architecture with zero downtime.
]

#section("Education")
#entry("M.Sc. Computer Science", where: "Technical University", when: "2015 – 2017")[
  Thesis on conflict-free replicated data types for collaborative editing.
]
#v(0.4em)
#entry("B.Sc. Computer Science", where: "Technical University", when: "2012 – 2015")[]

#section("Skills")
#grid(
  columns: (auto, 1fr),
  column-gutter: 1.2em,
  row-gutter: 0.6em,
  [*Languages*], [TypeScript, Rust, Python, SQL],
  [*Platforms*], [Linux, Docker, Kubernetes, PostgreSQL],
  [*Practices*], [Code review, testing, technical writing, mentoring],
)

#section("Languages")
English (native) · German (fluent) · Spanish (conversational)
