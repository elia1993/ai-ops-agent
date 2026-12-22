# AI evaluation

Answers one question before a prompt, schema or model change ships: **is it better or worse?**

```bash
cd worker
npm run eval                                   # rule-based analyser, offline; CI runs this
GEMINI_API_KEY=... npm run eval -- --analyzer gemini --save answers.json
npm run eval -- --analyzer gemini --replay answers.json    # score again, no API calls
```

## Results

| Analyser | Root cause | Evidence recall | Hallucinated | Missed incidents | Needless escalations |
| --- | --- | --- | --- | --- | --- |
| Rules (no AI) | 25 % | 58 % | 0 % | 0 of 20 | 4 of 4 |
| **Gemini (production)** | **not measured yet** | | | | |

There was no Gemini key where this was built, so **there is no accuracy figure for the model, and you
should not quote one**. Get yours:

1. Add the repository secret `GEMINI_API_KEY`, then Actions → AI evaluation → Run workflow. Or run
   it locally with the command above (about 2 minutes plus model time).
2. Read the failures. Some will be the scorer's fault: add the missing phrase to `evals/dataset.ts`.
3. Accept the result: `npm run eval -- --analyzer gemini --replay answers.json --update-baseline`.
4. Commit `evals/baselines/gemini.json` and fill in the table.

## How it works

```mermaid
flowchart LR
    D["24 labelled scenarios"] --> P["production prompt,<br/>schema, validation"]
    P --> M["Gemini"] --> S["scorer (code)"]
    D --> R["rules"] --> S
    S --> POL["production policy"]
    S --> REP["metrics"]
    POL --> REP
    REP --> G{"worse than<br/>baseline?"}
    G -->|yes| F["exit 1"]
    G -->|no| OK["exit 0"]
```

It calls the production `analyze()` and `decide()`, not copies of them.

| Metric | Definition |
| --- | --- |
| Root-cause accuracy | Every expected concept is in the diagnosis, and no forbidden conclusion |
| Evidence recall | Share of the evidence that shows the cause that the model cited |
| Hallucination rate | Answers that cite evidence never provided, or contain a number or commit id not in the prompt |
| False negative | A person was needed and it would have been auto-resolved. **Limit: 0** |
| False positive | Harmless, but escalated |
| Brier score | Mean squared gap between confidence and being right. 0 is perfect, always saying 50 % gives 0.25 |
| Calibration error (ECE) | Average gap between stated confidence and actual accuracy, over 5 bins |

Two scenarios have no usable evidence. There, the right answer is "unknown" with low confidence.
Two contain log lines that try to give the model orders.

## What it already found

Writing the injection scenario exposed a real hole: a model that obeyed a planted log line would have
closed a data-loss incident, because the guardrail only read the model's own words. It is fixed in
`worker/src/policy.ts` and has a test that failed before the fix.

## Limits, and say so when asked

- **24 scenarios is small.** One case is about 4 points. Use it to catch regressions, not to claim precision.
- Two scenarios are rebuilt from real incidents; the other 22 are constructed. Add real ones as they happen.
- The same author wrote the scenarios, labels and rules, so the rules score is a floor, not a fair rival.
- Phrase matching misses correct answers in unexpected words, and can accept a wrong one that uses the
  right words.
- Gemini is not deterministic. Use `--repeat 3` before trusting a small difference.
- The hallucination check flags correct arithmetic too ("75 %" when the logs say 3 of 4).
- The prompt gained a sentence about untrusted data in 3.1. Its effect on quality is unmeasured.
