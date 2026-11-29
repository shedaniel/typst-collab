#let sender = (name: "Jordan Smith", street: "12 Elm Street", city: "Springfield, 12345", email: "jordan@example.com")
#let recipient = (name: "Ms. Taylor Reed", company: "Reed & Partners Ltd.", street: "99 Market Square", city: "Metropolis, 67890")

#set document(title: "Letter", author: sender.name)
#set page(paper: "a4", margin: (left: 2.5cm, right: 2.5cm, top: 2.5cm, bottom: 2.5cm))
#set text(font: ("Libertinus Serif", "New Computer Modern"), size: 11pt, lang: "en")
#set par(justify: true, leading: 0.7em, spacing: 1.2em)

// Sender (right aligned)
#align(right)[
  *#sender.name* \
  #sender.street \
  #sender.city \
  #link("mailto:" + sender.email)[#sender.email]
]

#v(1.2cm)

// Recipient
#recipient.name \
#recipient.company \
#recipient.street \
#recipient.city

#v(0.8cm)
#align(right)[#sender.city.split(",").first(), #datetime.today().display("[month repr:long] [day], [year]")]
#v(0.6cm)

*Subject: Application for the position of Project Manager*

#v(0.4cm)

Dear Ms. Reed,

I am writing to express my interest in the position advertised on your website. With more
than six years of experience coordinating cross-functional teams, I am confident that I can
contribute to the continued success of Reed & Partners.

In my current role I manage a portfolio of projects with a combined budget of two million
euros, delivering consistently on time. I enjoy turning ambiguous goals into clear plans
and I value open, respectful communication.

I would welcome the opportunity to discuss how my background fits your needs, and I am
available for an interview at your convenience. Thank you for your time and consideration.

#v(0.4cm)
Yours sincerely,

#v(1.6cm)
#sender.name

#v(1fr)
#text(size: 9pt, fill: luma(110))[Enclosures: curriculum vitae, references]
