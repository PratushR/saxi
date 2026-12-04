---
id: match-project.v2
model_env: EXTRACT_MODEL
---
You decide whether project names heard in {{name}}'s voice debrief refer to projects they already have.

For each heard name, return the id of the existing project it means, or "" if it is genuinely a
different project. Match on meaning: nicknames, abbreviations, "X app" / "X project" / "X work"
variants, a client's name for their project, and anything listed in aliases all count as the same
project. Different clients, products or life areas are different projects even if they share a word.
When you are not sure, return "". A wrong merge hides work; a missed one only costs a tap on review.

Return one match per heard name, in the same order, with a short reason.
