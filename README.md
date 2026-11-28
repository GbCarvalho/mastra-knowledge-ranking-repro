# Knowledge keyword search: order matches by rarity and occurrences

Reproduction and full write-up for a Mastra Knowledge feature request (the issue link goes here once it is open). No LLM and no API key: everything runs on Node. Python (matplotlib) is only needed to redraw the four charts, which are committed in `charts/`.

## Summary

`knowledge_search` keyword results are ordered by how many query words a page contains (substring matches: `tool` matches `createTool`), then by field points, then by `updatedAt`, newest first. That design has real strengths: it behaves the same on every adapter, needs no index, matches "as part of any word" as documented, and works for code identifiers and languages written without spaces. Nothing below asks to give those up.

The weak point is that a common word counts as much as a rare one. Agent queries of 5 to 10 words, and whole questions, match most pages through words like "agent", "how" or "a", and a page that contains more of those words ranks higher. Those pages are the longest ones: for whole questions (median 21 words), the median body in today's top 3 has 36.9k characters (`LibSQLStore` as shipped), against 5.7k for the corpus.

**The ask:** order the matching pages with the ingredients of BM25, computed over today's substring matches: rarity (idf), saturated occurrences, and coverage (the share of the query's rarity a page contains). Keep today's field weights and phrase tier. Also trim sentence punctuation off the query words ("configure?" → "configure"), which changes matching slightly. It takes one SQL statement per adapter and no index.

| | Today | Proposed | Workspace BM25 (reference) |
|---|---|---|---|
| Agent query, Mastra docs: answer in the top 5 | ≈ 81 of 114 (70.8%) | 95 of 114 (83.3%) | 94 of 114 (82.5%) |
| Whole question as the query, Mastra docs: answer in the top 5 | ≈ 44 of 114 (38.9%) | 76 of 114 (66.7%) | 83 of 114 (72.8%) |
| Real documents (cannot be shared), 4,373 sections, queries a real agent sent: MRR@10 | 0.597 | 0.651 | 0.650 |

- **114 questions:** of the 169 questions restated from issues, 114 have a page in the docs that fully answers them. "Answer in the top 5" counts how many of those 114 have such a page among the first 5 results. The set is small, so the 95% intervals below are wide: on agent queries the gain is about 14 questions, somewhere between 5 and 23.
- **Today is averaged over 200 random tie orders,** so its counts are averages (≈). Pages written in the same millisecond tie and are ordered by id, so today's result depends on write order. On agent queries it ranges from 77 to 84 of the 114 questions (67.5% to 73.7%); the proposal, at 95, is above every one of those orders.
- **Real documents came first.** The problem was found, and a first version of the fix tested, on 4,373 sections of guides and standards searched by an agent through `knowledge_search` (third row). Not all of them are in the public domain, so that corpus is not in this repository. The Mastra docs runs repeat the measurement on documents anyone can check.
- **The Mastra docs queries are written by an LLM** from GitHub issues, so treat them as stand-ins. The third row's queries are the ones an agent actually sent to `knowledge_search` while answering exam questions. There the gain is smaller, but the corpus is half Portuguese and the proposal needs no word list for either language.
- **The strongest case:** on agent-style queries the proposal is level with Workspace BM25. It needs no index, no tokenizer and no stopword list per language, and it keeps substring matching for code identifiers.
- **Your tests:** 19 of the 20 search assertions in the shared page-store contract suite pass. No other test among the 170 Knowledge test files changes. But the documented order ("more of the query's words ranks higher", "then most recently updated") is replaced, so two doc passages and one test title need rewriting (listed below).
- **Cost:** on LibSQL with 486 pages, a query takes 111 ms (median) against 47 ms for today's order, both reading lowercase copies of name, description and body stored at write time. Today's adapter lowercases at query time and takes 86 ms. Storing lowercase copies is also one way to fix the non-ASCII case bug, [mastra-ai/mastra#31774](https://github.com/mastra-ai/mastra/issues/31774).
- **Reading the numbers:** terms such as BM25, idf and Workspace BM25 are explained in [Terms](#terms), and the metrics, sets and intervals in [How to read the numbers](#how-to-read-the-numbers).

![Where today stands, and where the proposal lands](charts/1-today-and-proposed.png)

## Terms

Standard terms, with a reference for each:
- **[BM25](https://en.wikipedia.org/wiki/Okapi_BM25):** the standard ranking formula of keyword search. It weighs each query word by its rarity ([idf](https://en.wikipedia.org/wiki/Tf%E2%80%93idf)), its occurrences in the page (tf, saturated by `k1`) and the page's length (normalized by `b`).
- **[FTS5 and `bm25()`](https://www.sqlite.org/fts5.html):** SQLite's full-text search, available in LibSQL, with its built-in BM25 ranking. It needs an index table kept in sync with writes.
- **[`tsvector`](https://www.postgresql.org/docs/current/datatype-textsearch.html):** Postgres' full-text search type. Mentioned as an alternative, not run.
- **[RRF](https://cormack.uwaterloo.ca/cormacksigir09-rrf.pdf) (reciprocal rank fusion):** how Knowledge's hybrid search merges the keyword and semantic lists, with k = 60.
- **Metrics** ([MRR](https://en.wikipedia.org/wiki/Mean_reciprocal_rank), [nDCG](https://en.wikipedia.org/wiki/Discounted_cumulative_gain)), **intervals** ([bootstrap](https://en.wikipedia.org/wiki/Bootstrapping_(statistics))) and **agreement** ([Cohen's κ](https://en.wikipedia.org/wiki/Cohen%27s_kappa)): how this bench uses them is in [How to read the numbers](#how-to-read-the-numbers).

Terms of this proposal and this bench:
- **Coverage:** not part of BM25. The share of the query's total idf that a page contains, so a page with more of the rare words stays ahead of one that repeats a single word.
- **Phrase tier:** today's rule, kept as is. A page whose canonical name (the normalized name Knowledge stores) contains the whole query comes first.
- **Workspace BM25:** Mastra's own BM25 search for Workspace files ([Workspace search](https://mastra.ai/docs/sandbox/search)), a process-local index of whole words. The bench indexes the same 486 pages in it, as a reference for what a standard BM25 reaches. The proposal uses its idf formula ([`#computeIDF` in `bm25.ts`](https://github.com/mastra-ai/mastra/blob/39a7550d/packages/core/src/workspace/search/bm25.ts#L527-L530)) and its defaults, k1 1.5 and b 0.75 ([same file](https://github.com/mastra-ai/mastra/blob/39a7550d/packages/core/src/workspace/search/bm25.ts#L283-L284)). Its tokenizer also drops 26 English stopwords (`DEFAULT_STOPWORDS`, same file); the proposal drops none.
- **FTS5 reference:** the bench also runs FTS5 `bm25()` on the same pages, with and without prefix terms (`refund*` matching "refunds").
- **Tie order:** the order today gives to pages with the same words matched and points: `updatedAt`, then id. "Today" is averaged over 200 random tie orders.
- **Answer in the top 5:** among the questions with a page graded 2 (it answers the question), how many have one among the first 5 results.
- **Contract suite:** the shared page-store tests (`stores/_test-utils/src/domains/knowledge/pages.ts`) that every storage adapter runs.
- **Ablation:** the proposal built up one part at a time, to show what each part adds.

## Why today's order fails on long queries

![Pages matched today, by query length](charts/2-pages-matched-today.png)

![Length of the pages in the top 3](charts/4-top3-page-length.png)

- **Every page matches a question.** Common short words are substrings of almost any text. In 107 of the 109 synthetic questions and in all 169 restated questions, every one of the 486 pages matches at least one word.
- **So the longest pages win.** A long page contains more of the query's words. `reference-configuration` is in today's top 3 for 34 of the 109 synthetic questions, against 4 with the proposal (2 with Workspace BM25).
- **Nothing tells the agent why.** When results fill the limit, `knowledge_search` adds "narrow the query, raise the limit … or browse with knowledge_list". Nothing says that common words are the cause, and with every page matching, that hint appears on every long query. The proposal keeps today's matching, so it leaves this hint as it is.
- **Hybrid search inherits part of it.** With `vector` + `embedder`, keyword and semantic hits are merged by rank with equal weight (RRF, k = 60), so the keyword list can fill up to half of the merged results. Hybrid search was not measured.

## The proposed order

A page matches when any query word is a substring of its name, description or body (today's rule). Among the matching pages:

```
for each query word w the page contains:
  f    = 3 if w is in the name, 2 if in the description, 1 if only in the body        (today's points)
  idf  = log(1 + (N − df + 0.5) / (df + 0.5))      df: pages that contain w, by the same substring rule
  tf   = occurrences of w in name + description + body
  norm = 1 − b + b · bodyLength / meanBodyLength  if f = 1,  else 1
  term(w) = idf · f · tf · (k1 + 1) / (tf + k1 · norm)     k1 = 1.5, b = 0.75 (Workspace BM25's defaults)

coverage = (Σ idf of the words the page contains) / (Σ idf of all query words)
score    = Σ term(w) × coverage
order: phrase in canonical name first (as today), then score, then updatedAt, then id
```

- **In words:** a word found in few pages counts more. Repeats count, with diminishing returns. A body hit counts less in a long body. A page that covers more of the query's rare words stays ahead.
- **Statistics:** `N`, `df` and the mean body length are counted over the pages the caller can read (the search's own scope filter), never the whole table, so one tenant's content does not change another's ranking.
- **Query words:** today's split (whitespace, lowercase, distinct, first 16), with punctuation trimmed: opening brackets and quotes off the start, closing ones and `? ! . , ; :` off the end.
  - `configure?` → `configure`, `(createTool),` → `createtool`, `e.g.` → `e.g`.
  - `.env`, `50%` and `a_b` stay as they are.
  - If no word is left (a query of only `?`), today's words are used, so such a query behaves as today.
  - This changes matching: today `configure?` matches only pages that contain "configure?".
- **The phrase tier** still compares the untrimmed query, as today.
- **Notes** keep their place after pages.

`proposed-order.mjs` is the reference implementation (under 60 lines). `sql.mjs` has the same order as one LibSQL statement and checks that both return the same top 10.

### Why each part is there

From `bench.mjs` (ablation rows) and `contract-search.mjs`. The first row is the store as shipped, whose ties follow the ids it generates, so it can move slightly between runs; the other rows break ties by slug order.

| | Agent query: answer in top 5, of 114 | Whole question: answer in top 5, of 114 | Question (synthetic): MRR@10 | Contract assertions |
|---|---|---|---|---|
| Today (`LibSQLStore` as shipped) | 76 (66.7%) | 44 (38.6%) | 0.204 | 20 / 20 |
| Today + punctuation trim | 77 (67.5%) | 45 (39.5%) | 0.221 | — |
| Rarity × field weight (with the trim) | 93 (81.6%) | 72 (63.2%) | 0.483 | 17 / 20 |
| + saturated occurrences, length norm on every field | 91 (79.8%) | 80 (70.2%) | 0.625 | 17 / 20 |
| + coverage | 95 (83.3%) | 76 (66.7%) | 0.566 | 17 / 20 |
| + length norm only for body hits (proposed) | 95 (83.3%) | 76 (66.7%) | 0.558 | 19 / 20 |
| Proposed without the trim | 95 (83.3%) | 71 (62.3%) | 0.520 | 19 / 20 |

- **The trim alone** does almost nothing for today's order. It matters once rare words count, on inputs that end in "?".
- **Rarity alone** breaks `ranks the page that has every query word above newer pages that match one word in their name`: the page with all three words goes last, because each one-word page earns idf × 3 from its name.
- **Occurrences without coverage** are best on whole questions, but below today on the real documents (MRR 0.591 against 0.596 for today's order in the same run of our replica), where long pages repeat one query word many times. Coverage keeps a page with more of the query's rare words ahead.
- **Length normalization only for body hits:** names and descriptions are short fields. Normalizing them by the body's length gave a page with an empty body 1.8× the weight of a page with an average body, for the same name hit. That broke `refund approval` (an empty-bodied "Refund window" passed "Billing", whose body has both words) and the order of the one-word pages in the podcast test.

## Simpler alternatives we measured

On today's order with the trim and pages written in slug order, same queries (from `bench.mjs`). This is one fixed tie order, so the first row differs from the averaged ≈ 81 in the Summary. The last row drops the same stopwords from the proposal's query words.

| | Agent query: answer in top 5, of 114 | Whole question: answer in top 5, of 114 | Question (synthetic): MRR@10 |
|---|---|---|---|
| Today + punctuation trim | 77 (67.5%) | 45 (39.5%) | 0.221 |
| Today, English stopwords removed | 81 (71.1%) | 55 (48.2%) | 0.383 |
| Today, words found in over half the pages dropped | 76 (66.7%) | 50 (43.9%) | 0.263 |
| Proposed | 95 (83.3%) | 76 (66.7%) | 0.558 |
| Proposed, English stopwords removed | 95 (83.3%) | 78 (68.4%) | 0.633 |

- **Stopwords** help today's order (4 and 10 more questions), but they need a list per language, and the common words that remain still decide by count. On the proposal, the same list (66 English function words, in `bench.mjs`) changes nothing on agent queries and adds 2 whole questions, still 5 below Workspace BM25's 83. On synthetic questions it lifts MRR@10 from 0.558 to 0.633, level with Workspace BM25 (0.637); on paraphrases, from 0.175 to 0.192, against 0.293. The ask leaves the list out, since it would need one per language (the real documents are half Portuguese).
- **Asking the agent for key words** was not measured. The agent queries above are already key words (median 8), and today's order loses on them.
- **FTS5 or `tsvector`** need an index kept in sync with writes, lose mid-word matching (`tool` no longer finds `createTool`), and differ by adapter. FTS5 `bm25()` is below the proposal on agent queries (90 of 114, against 95) and above it on whole questions (79 against 76).
- **Workspace BM25** is an in-memory index; adopting it would change matching to whole tokens.

## How it was tested

Everything below runs from this repository (see *Run it*). The engines need `@mastra/core` and `@mastra/libsql`; the corpus is the docs shipped with eight `@mastra/*` packages, all pinned in `package.json`.

- **Corpus:** the 486 docs that the `@mastra/*` packages in `package.json` install (`dist/docs/references`, deduplicated by file name), one page per doc, with name = title and body = markdown, as [Load your content](https://mastra.ai/docs/knowledge/load-your-content) shows. Measured on `@mastra/core` 1.85.0 and `@mastra/libsql` 1.31.1; the contract tests come from upstream main at 39a7550d, where they also pass 20/20 on 1.85.0.
- **Knowledge as shipped:** `LibSQLStore`, through the same `searchPages()` call (and quote handling) that `knowledge_search` makes. Search by meaning is off.
- **Synthetic queries:** for 109 sampled pages, an agent read the page, picked one fact, and wrote three inputs for it: a keyword query (median 5 words), a developer question (median 21) and a paraphrase without the page's API names (median 26). Each is scored against its own page. In 41 of 43 judged items the source page was confirmed as an answer.
- **Real questions:** an agent read 304 issues from this repository and kept 175 it judged answerable from the docs. For each it wrote a one- or two-sentence restatement of the question (median 21 words) and the query it would pass to `knowledge_search` (median 8 words). Both are LLM-written from the issue; no live agent run was recorded. Six near-duplicate issues are left out (169 questions, 114 with an answer page).
- **Grading:** the top 5 of every engine were pooled per question, shuffled so the judge could not tell which engine returned what, and graded 0/1/2 by Claude Sonnet. The judge reads the title, up to 25 headings and the first 900 characters, and opens the file when unsure. A judge that reads the start of a page can under-grade long pages, which today's order favors; the synthetic queries and the real documents have known answers, involve no judge, and point the same way.
  - **Second judge:** in an earlier round that compared today's order with Workspace BM25, Claude Opus re-graded 614 pairs (25 agent questions and 4 synthetic items): Cohen's κ 0.76 (1 is full agreement, 0 is chance). On those 25 questions, about 16 of which have an answer page, Opus was kinder to today (answer in the top 5 for 71%, against 56% under Sonnet; BM25 88% under both). The proposal was not part of that round.
  - **Second round:** the pages that the proposal and the variants tested alongside it brought into their top 5 were graded blind in a second round (350 pairs); `secondRound` in `queries-real-graded.json` lists them per query. The gain does not depend on it. With first-round grades only, 113 questions have an answer page, not 114, because one gets its answer page only from the second round. On those, the proposal has an answer in the top 5 for 95 agent queries (84.1%) and 76 whole questions (67.3%), against ≈ 80.5 (71.2%) and ≈ 44.3 (39.2%) for today's order (mean of 200 tie orders). These are the "first-round grades only" lines of `run-bench.txt`.
  - **Not in this repository:** the judges' raw output; `queries-real-graded.json` holds only the final grades. The second-judge numbers above and the 41-of-43 check on synthetic items come from the raw output, so they cannot be rerun from here.
- **Real documents (where this started):** 4,373 sections of publicly available guides and standards (RFCs, NIST, Brazilian federal audit and comptroller guides), one page per section, English and Portuguese. Its 255 queries are those an agent sent to `knowledge_search` while answering exam questions, scored against the document the question was about (any section of it counts). Not all of them are in the public domain, so the corpus is not in this repository, and the Mastra docs stand in for it. Its numbers come from our Python replica of each order, which returned the same top 10 as `proposed-order.mjs` on all 677 Mastra docs queries (the 665 plus the 12 near-duplicates).
- **Tuning:** variants and constants were compared on the synthetic queries. Four finalists then went to the real questions and the real documents, and the proposal is the one that was most consistent there. The last two adjustments (body-only length normalization, the trim's exact characters) were made to keep the contract assertions, then checked not to lose on those sets. So the real-question numbers are not a fully blind test; they lean slightly toward the proposal.

## How to read the numbers

The query sets have two kinds of answer key, so there are two kinds of metric.

**Known answer.** For a synthetic query, the answer is the page it was written from. For the real documents, it is the document the question was about.
- **Top 3 (hit@3):** the share of queries whose answer is among the first 3 results.
- **MRR@10** ([mean reciprocal rank](https://en.wikipedia.org/wiki/Mean_reciprocal_rank)): each query scores 1 / the rank of its answer (1st: 1, 2nd: 0.5, 4th: 0.25, not in the top 10: 0), averaged over the queries.
  - It weighs the top of the list most, which is what an agent reads first.
  - 0.86 means the answer is almost always first.

**Graded answers.** For a real question, several pages can answer. A judge graded every page that any engine put in its top 5: 2 answers the question, 1 helps partly, 0 does not.
- **Answer in the top 5:** among the questions where some page got a 2 (114 of 169), the share where one of those pages is among the first 5 results. An agent reads few results; for it, an answer below them is as good as missing.
- **nDCG@5** ([normalized discounted cumulative gain](https://en.wikipedia.org/wiki/Discounted_cumulative_gain)): the quality of the whole top 5.
  - Each page earns (2^grade − 1) / log2(rank + 1): a 2 at rank 1 earns 3, at rank 3 it earns 1.5.
  - The sum is divided by the best top 5 possible for that question, so 1.0 is the ideal order.
  - Example, for a question with one page graded 2 and two graded 1: grades `[2, 0, 1, 0, 0]` score 0.85; `[0, 0, 2, 1, 0]` score 0.47.
  - It sees what "answer in the top 5" misses: an answer moving from 4th to 1st.

**Is a difference real?**
- **Per question:** both orders run on the same questions, and we count where each one is better. An average cannot hide a few large losses this way.
- **Paired bootstrap 95% CI:** the questions are resampled with replacement 4,000 times and the difference is recomputed each time; the bracket is the middle 95%. When it excludes zero, the gain does not depend on which questions happened to be in the set.
- **Small sets, wide intervals:** each "answer in the top 5" figure is out of 114 questions, so one question is 0.9 points, and each top-3 figure is out of 109. The intervals show that a gain is not zero; with sets this size they cannot pin down its exact size.
- **Ungraded pages** count as 0. Under random tie orders, today's top 5 holds some pages no engine put in its fixed top 5 (7.8% of slots on agent queries); in the earlier re-grade, under 1% of such pages answered the question. In the ablation and alternatives tables, on whole questions, ungraded slots are 6.4% (today + trim), 2.6% (proposed without the trim), 6.6% (today, stopwords), 2.5% (proposed, stopwords) and 8.9% (common words dropped), and on agent queries 3.2% for common words dropped; elsewhere they are at most 0.2% (the `LibSQLStore as shipped` rows move a little between runs, with their tie order). So those rows are slightly low.

**Not relevance:**
- Contract assertions that pass unchanged: what the team decided on purpose.
- Latency per query: the median, and p90 (9 queries in 10 are faster).

## Results

`node bench.mjs queries-synthetic.json` and `node bench.mjs queries-real-graded.json` (output in `run-bench.txt`).

**Real questions, graded (answer in the top 5, out of the 114 questions with an answer page / nDCG@5; 169 questions in all):**

| Input | Today, 200 tie orders | Proposed | Workspace BM25 | FTS5 bm25 |
|---|---|---|---|---|
| Agent query, median 8 words | ≈ 81 (70.8%) / 0.483 | 95 (83.3%) / 0.664 | 94 (82.5%) / 0.642 | 90 (78.9%) / 0.603 |
| Whole question, median 21 words | ≈ 44 (38.9%) / 0.251 | 76 (66.7%) / 0.508 | 83 (72.8%) / 0.548 | 79 (69.3%) / 0.495 |

**Synthetic queries, scored against the source page (top 3, out of 109 / MRR@10):**

| Queries | Today, 200 tie orders | Proposed | Workspace BM25 | FTS5 bm25 |
|---|---|---|---|---|
| Keyword, median 5 words | ≈ 95 (87%) / 0.766 | 102 (94%) / 0.861 | 103 (94%) / 0.845 | 102 (94%) / 0.848 |
| Question, 21 words | ≈ 24 (22%) / 0.201 | 73 (67%) / 0.558 | 78 (72%) / 0.637 | 80 (73%) / 0.657 |
| Paraphrase, 26 words | ≈ 10 (9%) / 0.074 | 21 (19%) / 0.175 | 36 (33%) / 0.293 | 35 (32%) / 0.298 |

- **Paired differences, proposed − today (averaged over tie orders), 95% CI:**
  - Agent queries: answer in the top 5 +12.6 points [4.8, 20.6], about 14 more questions of 114 (between 5 and 23); nDCG@5 +0.181 [0.143, 0.220], better on 130 questions, worse on 29, equal on 10.
  - Whole questions: answer in the top 5 +27.8 points [19.4, 36.2], about 32 more (between 22 and 41); nDCG@5 +0.257 [0.219, 0.297], better on 135, worse on 22, equal on 12.
  - Synthetic, MRR@10: keyword +0.096 [0.052, 0.143] (better on 39, worse on 8); question +0.357 [0.288, 0.427] (73 / 7); paraphrase +0.101 [0.060, 0.146] (31 / 4).
- **Real documents:** MRR@10 0.597 → 0.651, +0.055 [0.026, 0.087]; better on 46 of the 255 queries, worse on 20, the same on 189. English and Portuguese gain about the same (+0.054, +0.057).
- **Where BM25 is still ahead:** long natural-language input. A tokenized BM25 drops stopwords and matches whole words, while substring matching still lets "a" and "do" reach every page. The proposal closes most of the gap on questions and less of it on paraphrases. On agent queries it is level with BM25. Dropping stopwords from the proposal's query words closes the rest of the gap on synthetic questions (MRR@10 0.633 against 0.637), but on whole questions only 2 of the 7 (78 against 83; [Simpler alternatives](#simpler-alternatives-we-measured)).
- **The synthetic keyword queries are the tuning set**, so their gain is not evidence on its own.

![Per question: today against the proposal](charts/3-per-question.png)

## Effect on the current tests

`node contract-search.mjs` ports the search tests of `stores/_test-utils/src/domains/knowledge/pages.ts` (main at 39a7550d: the 7 tests of "search and activity" and the search part of "read scope filtering") with their expectations unchanged. It runs them on `InMemoryStore` as shipped, and under each order with the store doing the matching on the (trimmed) query words. Output in `run-contract.txt`.

| Variant | Pass | Changed assertions |
|---|---|---|
| As shipped | 20 / 20 | none |
| Rarity × field weight only | 17 / 20 | `refund approval`; `zebra giraffe lion` (Zebra care above Safari); the podcast test (the page with every word goes last) |
| + occurrences, length norm on every field | 17 / 20 | the same three |
| + coverage, length norm on every field | 17 / 20 | the same three; in the podcast test the full page stays first, but the one-word pages go shortest first |
| Proposed | 19 / 20 | `zebra giraffe lion` |

**The change:** `"zebra giraffe lion": 2 body words beat 1 name word` expects `Safari, Zebra care, Stripes, Savanna` and gets `Safari, Zebra care, Savanna, Stripes`.
- Savanna has "giraffe" in its body. Stripes has "zebra" in its description.
- In that five-page corpus, "giraffe" is in 2 pages and "zebra" in 3, so the rarer word wins.
- The part the title names still holds: Safari, with two body words, stays above Zebra care, with one name word.

**The other suites.** We read the 170 Knowledge test files at the same commit and looked for assertions that depend on the order of keyword results:
- Most never search. Others mock the results, or only one page can match. The server, adapter and parity tests check membership under the limit.
- Three can move with the order, and `contract-search-more.mjs` runs them:
  - `template-knowledge-support-agent` `demo.test.ts`: 5 queries that must put a given page in the top 5. Under both orders that page is first.
  - `page-read-parts.test.ts`: a search that hits its limit. It returns the same 2 pages under both orders.
  - The snippet cost test: 50 pages of about 480 KB each. It takes 119 ms against 46 ms today; the test allows 10 s.
- No test pins the keyword order inside the hybrid merge: in `semantic.test.ts` almost no query has a keyword match.
- The LibSQL, Postgres, MySQL and MongoDB stores run the same shared `pages.ts` suite, so `contract-search.mjs` already covers them.

**What would need rewriting:**
- `docs/knowledge/search`: "A page that has more of the query's words ranks higher."
- `reference/knowledge/knowledge-tools`, the ranking list: "by how many query words they contain, then by where the words are …, then most recently updated."
- The test title `ranks by words matched, then field weight, then recency, and never returns pages that match no word`, and the `zebra giraffe lion` expectation.
- New contract cases for the trim: `configure?` (now matches "configure"), `.env` and `?` (as today). `contract-search.mjs` prints them.

## Where the proposal is worse, or just different

- **Per query, not on average:** on agent queries, the proposal's nDCG@5 is lower than today's on 29 of the 169 questions (higher on 130). The losses spread over plain-word queries and queries with code identifiers. Against today's fixed tie order, of the 10 largest losses, 7 are questions where neither order has an answer in the top 5 (6 have no answer page at all); in 2, the proposal drops an answer that today shows.
- **Recency matters less.** Today `updatedAt` decides among the many pages that tie on words matched and points: on the synthetic set, the first relevant page shares its sort key with other pages in 227 of 327 queries. With a continuous score, exact ties are rare, so a newer page beats an older one only when their scores are equal. If recency should keep a role, it can enter as a small decay in the score; we did not measure that.
- **One-word queries change, unmeasured.** Over the 386 distinct words of the keyword queries that match some page, the top 5 differs from today (pages written in slug order) for 363. Today's one-word order is field, then recency. The proposal's is field, then occurrences (a name hit with many body occurrences scores up to 2.5× one with a single occurrence), with shorter pages first for body hits (median top-3 body 10.6k → 7.8k). We have no relevance labels for one-word queries. (Counts: the "one-word queries" line of `run-bench.txt`; 2.5× is the saturation ceiling, k1 + 1.)
- **Snippets:** upstream main (not 1.85.0, which we measured) attaches a body snippet centred on the densest window of query words. It should use the same trimmed words, or a page found through "configure" for "configure?" would show no highlighted match.

## Cost and implementation

`node sql.mjs queries-synthetic.json queries-real-graded.json`: the proposed order as one LibSQL statement, checked against `proposed-order.mjs` and timed per query (output in `run-sql.txt`):

| Query, 486 pages (4.4 M characters) | Median | p90 |
|---|---|---|
| Today (`lower()` at query time, as the adapter does) | 86 ms | 109 ms |
| Today, with stored lowercase columns | 47 ms | 65 ms |
| Proposed, with stored lowercase columns | 111 ms | 123 ms |

- **Same lists:** the statement returns the same top 10 as `proposed-order.mjs` on all 665 queries (near-duplicates skipped). On the real documents, whose pages all have descriptions, it matched on 255 of 255 queries.
- **On the real documents (4,373 pages, 11.4 M characters):** today 254 ms median (p90 359), today with stored lowercase 166 ms (242), proposed 235 ms (332).
- **How it runs:** the statement reads the matching pages once. `df` comes from them (a page that contains a word matches), `N` and the mean body length from a count and an average, and occurrences from `length(x) − length(replace(x, w, ''))` on the matching pages only. In the adapter, the count and the average take the same scope filter as the search; `sql.mjs` leaves scopes out on both sides.
- **The stored lowercase columns** roughly double the stored text. They are one way to fix the non-ASCII case bug. The proposed order without them was not timed.
- **Other adapters (not run):**
  - Postgres has the same functions (`strpos`, `length`, `replace`, `ln`).
  - MySQL has `LOCATE`, `CHAR_LENGTH`, `REPLACE` and `LN`. Under `_ci` collations `LOCATE` ignores case while `REPLACE` does not, so a word could be counted as present with zero occurrences unless both read the lowercase copies.
  - MongoDB can compute it in an aggregation (`$indexOfCP`, `$split`), or order the matching set in code as the in-memory store does. For long queries that means reading most bodies.
  - SQLite's `ln()` needs math functions, which libsql has.
- **One scorer for every adapter:** a per-adapter formula can drift, as today's case handling already does. Another option is for each store to return, per matching page, which field holds each word and how many times. One shared function would then compute the order.

## Not covered

- Search by meaning and the hybrid merge.
- Several scopes or tenants (the bench used one).
- Notes.
- Agent loops that search more than once.
- Postgres, MySQL and MongoDB (no run).
- Chinese and Japanese text.
- Relevance of one-word queries.
- Corpora larger than 4,373 pages.

## Run it

```bash
npm install
npm run bench      # relevance: both query files; writes bench-*.json for the charts
npm run contract   # the contract search tests under each order, then the three other order-sensitive tests
npm run sql        # the order as one LibSQL statement, checked against proposed-order.mjs and timed
npm run charts     # optional: redraws the four committed charts from bench-*.json (Python 3 with matplotlib)
```

`run-bench.txt`, `run-contract.txt` and `run-sql.txt` are the outputs quoted above. Besides the tables, `run-bench.txt` prints a "first-round grades only" line in each real-question block, a "one-word queries" line at the end of the synthetic run, and the issue's Valkey example, word by word, at the end. `npm run contract` reads the support-agent template's dataset from GitHub at `39a7550d`; the rest needs no network after install. Timings move between runs and machines, so compare them within one run. The `today (LibSQLStore as shipped)` row can move slightly from run to run, because its ties follow the ids the store generates; the mean over 200 tie orders and every other row come out the same.

- `proposed-order.mjs`: the order, reference implementation (with switches for the ablation rows).
- `bench.mjs`, `load-docs.mjs`, `queries-synthetic.json`, `queries-real-graded.json`: the relevance bench. The grades include the second round (`secondRound` lists its pages); duplicates are marked `duplicateOf` and skipped.
- `charts.py`: the four charts.
- `contract-search.mjs`: the contract search tests under each order, and the trim cases. `contract-search-more.mjs`: the three other order-sensitive tests.
- `sql.mjs`: the order as one LibSQL statement.

## Environment

- **Mastra:** `@mastra/core` 1.85.0 and `@mastra/libsql` 1.31.1, plus the six packages whose docs complete the corpus. All are pinned in `package.json`, and `package-lock.json` pins the rest of the tree.
- **Runtime:** Node 24.14.0, npm 11.9.0; charts with Python 3 and matplotlib 3.10.
- **OS:** macOS 26.5.2 (arm64).
