# BAM Design Checker

Checks a draft social media graphic against the BAM brand guideline and says what to fix. Runs inside the Zawadie hub at `/bam-design-checker`. Design: `docs/2026-12-18-design.md`.

## First use

1. A hub admin grants people the solution, and on the Admin page chooses the **guideline manager**.
2. The manager (or an admin) opens **Rules**, uploads the guideline PDF, reviews the drafted rules and publishes them.
3. People check designs on **New check**.

## Settings (the hub's `.env`)

| Name | Default | Meaning |
|---|---|---|
| `BAM_DESIGN_OPENAI_API_KEY` | `OPENAI_API_KEY` | OpenAI key. Without one, checks and guideline reading are off. |
| `BAM_DESIGN_OPENAI_MODEL` | `gpt-6-luna` | Must accept images and PDF files. |
| `BAM_DESIGN_PRICE_INPUT_PER_MTOK` | `0.1` | USD per million input tokens, used to estimate spend. |
| `BAM_DESIGN_PRICE_OUTPUT_PER_MTOK` | `0.5` | USD per million output tokens. |
| `BAM_DESIGN_MONTHLY_BUDGET_USD` | `20` | AI calls stop when the month's (UTC) estimate reaches this. |
| `BAM_DESIGN_DATABASE_URL` | the hub's `DATABASE_URL` | Tables are prefixed `bam_design_`. |

The budget is checked before each call, so the last call of a month can go a little over it.

## Reference logos

On the Rules tab the guideline manager or an admin adds the current and the old (not allowed) logos as PNG, JPEG or SVG. They are stored in the database as small PNGs (never in Git: the repository is public) and sent to the AI with every check, so it can tell a current logo from an old one. At most 8.

## Privacy

The guideline and the designs are sent to OpenAI with response storage off. The guideline PDF is not kept; designs are kept in MySQL until deleted. **This repository is public: never commit BAM material.**

## Develop

```bash
node apps/bam-design-checker/dev.js      # http://127.0.0.1:8110/bam-design-checker/  (no hub, no login)
npx vitest run apps/bam-design-checker   # API tests need TEST_DATABASE_URL
```

`DEV_ROLE=employee` acts as an ordinary user. `DEV_FAKE_AI=1` answers without calling OpenAI.
