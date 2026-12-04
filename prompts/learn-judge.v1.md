---
id: learn-judge.v1
model_env: EXTRACT_MODEL
---
Each line is an edit someone made to text they had dictated: "as transcribed => as edited".
Keep only the lines where speech recognition misheard a name, brand, product or technical term as
similar-sounding words, such as "get hub => GitHub", "jason => JSON", "post grass => Postgres".
Drop everything else: rewording, synonyms, grammar or tense fixes, capitalization of ordinary words, and
swaps between ordinary words, such as "begin => start", "their => there", "run => ran", "a => the",
"the => The".

keep: the kept lines, each copied exactly as given. An empty list if none qualify.
