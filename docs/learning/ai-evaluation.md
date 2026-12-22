# AI evaluation

## 1. What it is

A regression test for a component whose output changes from run to run. Instead of "is this answer equal to
X", you measure a set of answers and compare the score with the last accepted one.

## 2. Why we use it here

The prompt and the model names are code that can break silently. `gemini-flash-lite-latest` can start pointing
to a different model without any commit. Without a measurement, nobody would notice until a wrong ticket did harm.

## 3. How it works internally

1. `evals/dataset.ts`: 24 scenarios with alert, evidence and the expected result.
2. `evals/run.ts` calls the **production** `analyze()`.
3. `evals/lib/score.ts` compares answer and label with string matching and arithmetic.
4. The answer also goes through the **production** `decide()`, which gives false positives and negatives.
5. `regressions()` applies hard limits first, then compares with the baseline.

The **hallucination check** collects every number of two or more digits and every commit id from the diagnosis.
Anything not in the prompt is flagged. It is crude, explainable and always gives the same result.

## 4. Terms

| Term | Meaning |
| --- | --- |
| Ground truth | The label a person wrote |
| False negative | Needed a person, would have been closed. **The dangerous one** |
| False positive | Needless escalation. Costs time |
| Calibration | When it says 80 %, is it right 80 % of the time? |
| Brier score | Mean of (confidence − correct)² |
| Baseline | The last accepted scores |
| LLM-as-a-judge | A model grades a model. Flexible, but it drifts and shares blind spots |

## 5. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| A correct answer is marked wrong | Unusual wording: add the phrase to the concept |
| Scores jump between runs | Randomness: `--repeat 3` |
| "Number of answers changed" | The dataset or `--repeat` changed: accept a new baseline on purpose |
| Many "no answer" cases | Free-tier limit (429) |

## 6. Interview questions

**What accuracy does your agent have?** Only answer with a number you measured. Until then: "The harness and the rule-based
baseline are done, 25 % on root cause. The Gemini run is the next step." That is a better answer than an invented 95 %.

**Why not let GPT or Gemini grade the answers?** Root cause, citations and numbers can be checked by code, which is
free and repeatable. I would add a judge for writing quality, after checking it against human grades.

**Why does confidence matter?** Policy uses `confidence ≥ 0.8`. If the model says 0.9 and is right half the time, that
threshold protects nothing. The calibration table shows it.

**What did it find?** The injection case: the guardrail read only the model's words, so an obedient model could have closed
a data-loss incident. I fixed the policy, and the test that failed before now passes.

**24 cases, is that enough?** For catching a clear regression, yes. For claiming a precise accuracy, no.

## 7. Exercises

1. Run `npm run eval`. Pick a FAIL and explain it from the scenario and `rules.ts`.
2. Add a rule that fixes one case. Did others change? That is why you measure the whole set.
3. Run Gemini, then `--replay` the answers. Judge 10 by hand. Where does the scorer disagree with you?
4. Delete the sentence about untrusted data from `SYSTEM` and compare the two injection cases.
5. Write a scenario from a real Stashly incident. Label it **before** you see the model's answer.
6. Work out a Brier score by hand for (0.9, right), (0.9, wrong), (0.3, wrong).

## 8. Failure scenarios

| Scenario | Handling |
| --- | --- |
| Google changes the model behind `-latest` | Run the evaluation on a schedule, or pin a version |
| The prompt is tuned until these 24 pass | Overfitting. Keep some new cases unseen until the end |
| Labels are wrong | Confident nonsense. Have someone else review them |
| Scores rise, users complain | The dataset does not look like reality: add real incidents |
