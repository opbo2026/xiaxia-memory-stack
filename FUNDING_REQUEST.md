# Funding Request — Xiaxia Memory Stack for OpenClaw

Copy-paste ready blurbs for GitHub / Discord / ClawHub / forums.
English first, Chinese after. Every number is a live measurement from 2026-12-09.

---

## A. Long form (GitHub README intro / funding page / ClawHub description)

> **Xiaxia Memory Stack** is a four-layer long-term memory system for OpenClaw, built *on top of*
> the official memory primitives rather than against them.
>
> Running in production since May 2026. Live measurements (2026-12-09):
> **519,462** authority rows in MySQL (27 tables), **458,425** historical-session vectors in Qdrant
> (768-dim, Cosine), **779** curated failure lessons in an FTS5 experience store, and **413**
> written-up incidents that became numbered iron rules.
>
> We audited our stack against OpenClaw 2026.12.5 layer by layer and **found two of our own
> assumptions were wrong** — we had L3 rewriting the curated core (now a sidecar reader only, because
> official `dreaming consolidation` is the single writer), and we were fanning out every query to all
> backends in parallel (now the official two-lane model: zero-model Lane1, escalate to Lane2 only
> when Lane1 is weak). Both corrections are documented with measurements.
>
> **The headline finding:** OpenClaw's own native index holds **26,123 chunks** while the authority
> store holds **519,462 rows**. Official `memory.search` provably cannot cover the store that encodes
> our hard-won rules — which is precisely why that layer has to stay.
>
> ### What funding pays for
>
> | | |
> |---|---|
> | **Embedding / vector compute** | Re-embedding 458,425 points as the embedding model evolves; nightly incremental indexing of new sessions into Qdrant |
> | **Storage** | MySQL `ai_memory` (27 tables, 519K rows) + Qdrant vectors + cold transcript archive — all growing daily |
> | **Experience curation** | Turning raw failure captures into reviewed atomic lessons. Currently manual, and the highest-leverage work in the whole system |
> | **Packaging** | A ClawHub plugin so others get these four layers instead of rebuilding them, plus schemas and migration tooling |
>
> **Preferred forms:** recurring sponsorship · compute/storage credits · contributors with MySQL / Qdrant / Go experience · API credits for embedding and evaluation runs.
>
> *OpenClaw only makes a qualitative leap with real long-term memory. We'd like to keep building the
> part that official OpenClaw deliberately leaves open.*

---

## B. Short form (Discord post, forum, X/Twitter, Mastodon)

> **We built a four-layer long-term memory stack for OpenClaw and we're looking for funding.**
>
> It runs alongside (not against) OpenClaw's official memory: L1 git-versioned context files,
> L2 a curated FTS5 store of **779 failure lessons**, L3 a MySQL authority store with **519,462 rows**
> across 27 tables, L4 **458,425** Qdrant session vectors plus a cold transcript archive.
>
> The interesting part: we audited our own stack against OpenClaw 2026.12.5 and found **two of our
> assumptions were wrong** — L3 was rewriting the curated core (official `dreaming consolidation` is
> the single writer; L3 is now a sidecar reader) and every query fanned out to all backends in parallel
> (official recall is Lane1 → Lane2, escalate only when needed). Both fixes are documented with numbers.
>
> Why this layer still matters: **OpenClaw's native index has 26,123 chunks. Our authority store has
> 519,462 rows.** Official `memory.search` can't reach the rows where the hard-won rules live.
>
> Funding goes to embedding compute, storage, experience curation, and shipping a ClawHub plugin so
> others don't rebuild it. Stars, mentions, sponsorships, and introductions all help.
>
> Repo + details in the thread. Repo: https://github.com/opbo2026/xiaxia-memory-stack

---

## C. One-liner (commit message, plugin description, comment)

> Four-layer long-term memory stack for OpenClaw — 519,462 authority rows, 458,425 vectors, 779 curated failure lessons, and the discipline rules they became. Audited against OpenClaw 2026.12.5: two of our assumptions were wrong and we fixed both. Seeking funding for compute, storage, curation, and ClawHub packaging.

---

## D. 中文版（微信 / 中文社区 / 朋友圈 / V2EX / 知乎）

> **我们给 OpenClaw 做了一套四层长期记忆架构，正在寻求开发资金。**
>
> 是在官方记忆能力**之上**加层，不是对着干。生产运行中，实测（2026-12-09）：
> MySQL 权威库 **519,462 行 / 27 表**、Qdrant 历史会话向量 **458,425 点**、
> FTS5 失败经验库 **779 条**、失败教训文档 **413 篇**（每篇都沉淀成一条编号铁律）。
>
> 最有意思的部分：我们把自己的栈对着 OpenClaw 2026.12.5 逐层对账，**发现自己原本的两条假设是错的** ——
> ① L3 在回写 L1，这与官方 `dreaming consolidation` 的"唯一写者"冲突，改成 L3 只做旁挂检索库；
> ② 任何查询都三路并行，改成官方的 Lane1（零模型）→ Lane2（命中不足才升级）。两处都带实测数字。
>
> **关键发现**：OpenClaw 官方原生索引只有 **26,123 chunk**，而我们的权威库有 **519,462 行** ——
> 官方 `memory.search` 覆盖不到真正编码血泪规则的那部分行。所以这一层必须留。
>
> 钱用来买：嵌入/向量算力（45.8 万点重算 + 每晚增量索引）、存储（MySQL + 向量 + 冷归档，每天在涨）、
> L2 经验策展工时（目前全手工，是全系统杠杆最高的活）、以及**打包成 ClawHub 插件**让别人不用重造。
>
> 希望的资助形式：持续赞助 · 算力/存储额度 · 有 MySQL/Qdrant/Go 经验的贡献者 · 嵌入与评测 API 额度。
>
> 一个 star、一句转介、一笔赞助，或者引荐给投开源基础设施的人，都有帮助。
> 仓库与详情见：https://github.com/opbo2026/xiaxia-memory-stack
>
> **OpenClaw 只有具备真正的长期记忆，才会有质的飞跃，不然就是在原地打转。**

---

## E. Funding-item table (for a dedicated FUNDING.md)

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
