"""The investigation pipeline:

alert -> dedup -> evidence (New Relic + GitHub) -> AI analysis
      -> policy decision -> act (Jira / GitHub issue / log) -> telemetry
"""

import logging
import time

from agent import analyzer, policy, telemetry
from agent.actions import github_issue, jira
from agent.config import Settings
from agent.dedup import Deduper
from agent.evidence import github, newrelic
from agent.models import Alert, TriageResult

log = logging.getLogger("ai-ops-agent")


def investigate(alert: Alert, settings: Settings, deduper: Deduper) -> TriageResult:
    started = time.time()
    if deduper.is_duplicate(alert.dedup_key):
        telemetry.report(settings, status="duplicate", service=alert.service, source=alert.source)
        return TriageResult(status="duplicate", decision_reason="same incident already handled in this window")

    skipped = []
    if not (settings.newrelic_user_key and settings.newrelic_account_id):
        skipped.append("newrelic evidence (no NEW_RELIC_USER_KEY/ACCOUNT_ID)")
    if not settings.github_token:
        skipped.append("github evidence (no GITHUB_TOKEN)")
    evidence = newrelic.collect(alert, settings) + github.collect(alert, settings)

    analysis = analyzer.analyze(alert, evidence, settings)
    status, reason = policy.decide(alert, analysis, settings)
    result = TriageResult(status=status, analysis=analysis, evidence=evidence, decision_reason=reason, skipped=skipped)

    if status == "auto_resolved":
        log.info("[AUTO-RESOLVED] service=%s reason=%s action=%s", alert.service, reason, analysis.suggested_action)
    else:
        if jira.configured(settings):
            result.jira_issue_key = jira.create_issue(alert, analysis, evidence, reason, settings)
        else:
            result.skipped.append("jira (not configured)")
        try:
            result.github_issue_url = github_issue.create_issue(alert, analysis, evidence, settings)
        except Exception as exc:
            result.skipped.append(f"github issue ({type(exc).__name__})")
        log.info("[ESCALATED] service=%s jira=%s reason=%s", alert.service, result.jira_issue_key, reason)

    telemetry.report(
        settings,
        status=status,
        service=alert.service,
        source=alert.source,
        severity_score=analysis.severity_score,
        confidence=analysis.confidence,
        evidence_items=len(evidence),
        triage_seconds=round(time.time() - started, 1),
        jira_issue=result.jira_issue_key or "",
    )
    return result
