# Funding

We are looking for support to keep developing this project.

## What the money is for

| Item | Concrete ask | Why it is not optional |
|---|---|---|
| Embedding compute | Re-embed 458,425 Qdrant points on model change; nightly incremental session indexing | Official `memory.search` indexes workspace files only; historical-session vectors are outside it |
| Storage | MySQL `ai_memory` (27 tables, 519K rows, 415K tool-call audit rows) + Qdrant + cold transcript archive | Growing daily; the audit trail is what makes post-hoc incident analysis possible |
| Experience curation | ~N analyst-hours per month turning raw failure captures into reviewed atomic lessons | This is the layer that measurably changed our engineering quality; raw captures are not usable |
| Packaging & CI | ClawHub plugin, schema publishing, migration tooling, CI on 3 OSes | The point of the work is that other long-running agents can adopt it |
| Evaluation harness | Recall-quality benchmark against official search only | Without it we cannot prove the extra layers beat official recall |

---

## F. Notes for the poster (not published)

* **Do not publish** real names, ID numbers, internal IPs, credentials, or the `MYSQL_PWD` environment
  variable name. Use the sanitized README in `publish/memory-stack/`.
* **Keep the numbers dated.** Every figure is a 2026-12-09 measurement. If a later post cites them,
  re-measure first and update the date — a stale number in a funding post destroys trust faster than
  any admission.
* **Lead with the two corrections, not with the row counts.** "We found two of our own assumptions
  were wrong and fixed both" is what makes the project credible to an engineering audience.
* **Say plainly that official OpenClaw already does most of the basics.** Overclaiming gets a
  maintainer to close the thread, and the maintainers are the people whose attention turns into funding.
* **Ask for one specific thing** in the first post (e.g. compute credits) — broad "please fund us"
  posts convert far worse than a concrete ask.
