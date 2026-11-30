import httpx

from agent.evidence import github, newrelic
from agent.models import Alert

ALERT = Alert(service="stashly-web", error_message="AI failures", source="newrelic")


def test_nrql_is_scoped_to_the_service_and_quoted():
    q = newrelic.queries_for(Alert(service="evil' OR 1=1", error_message="x"))
    for query in q.values():
        assert "`service.name` = 'evil\\' OR 1=1'" in query
    assert all("SINCE" in v for v in newrelic.queries_for(ALERT).values())


def test_newrelic_collect(settings, monkeypatch):
    def fake_post(url, json, headers, timeout):
        assert headers["API-Key"] == "test-nr"
        assert json["variables"]["account"] == 123
        rows = [{"message": "web ai_error", "kind": "timeout"}] if "level = 'error'" in json["variables"]["nrql"] else []
        return httpx.Response(
            200, json={"data": {"actor": {"account": {"nrql": {"results": rows}}}}}, request=httpx.Request("POST", url)
        )

    monkeypatch.setattr(httpx, "post", fake_post)
    items = newrelic.collect(ALERT, settings)
    assert items and all(i.source == "newrelic" for i in items)
    assert "kind=timeout" in items[0].detail


def test_newrelic_skipped_without_keys(settings, monkeypatch):
    monkeypatch.delenv("NEW_RELIC_USER_KEY")
    from agent.config import Settings

    assert newrelic.collect(ALERT, Settings()) == []


def test_github_commits_and_failed_step(settings, monkeypatch):
    def fake_get(url, params=None, headers=None, timeout=None):
        req = httpx.Request("GET", url)
        if url.endswith("/commits"):
            return httpx.Response(
                200,
                json=[
                    {
                        "sha": "abcdef1234",
                        "commit": {"author": {"date": "2026-11-30T10:00:00Z"}, "message": "Fix AI hang\n\nbody"},
                    }
                ],
                request=req,
            )
        return httpx.Response(
            200, json={"jobs": [{"name": "send", "steps": [{"name": "Run script", "conclusion": "failure"}]}]}, request=req
        )

    monkeypatch.setattr(httpx, "get", fake_get)
    items = github.collect(ALERT.model_copy(update={"github_run_id": "99"}), settings)
    assert "abcdef1 " in items[0].detail and "Fix AI hang" in items[0].detail
    assert "step 'Run script'" in items[1].detail
    assert items[1].link.endswith("/actions/runs/99")
