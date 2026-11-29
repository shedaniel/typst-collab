#import "lib.typ": *

#set document(title: "Project Report", author: "Your Name")
#show: report.with(title: "Project Report", subtitle: "A structured document with chapters", author: "Your Name", date: datetime.today())

#include "chapters/01-introduction.typ"
#include "chapters/02-analysis.typ"
#include "chapters/03-conclusion.typ"
