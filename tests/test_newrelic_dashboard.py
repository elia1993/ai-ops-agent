import importlib.util
import pathlib

spec = importlib.util.spec_from_file_location("dashboard", pathlib.Path(__file__).parents[1] / "newrelic" / "dashboard.py")
dashboard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dashboard)


def test_same_panels_as_grafana_on_a_non_overlapping_grid():
    w = dashboard.widgets(123)
    assert [x["title"] for x in w] == [p[0] for p in dashboard.grafana.PANELS]
    cells = {(x["layout"]["row"], x["layout"]["column"]) for x in w}
    assert len(cells) == len(w)
    assert all(x["layout"]["column"] + x["layout"]["width"] - 1 <= 12 for x in w)


def test_every_widget_is_a_scoped_nrql_query():
    for x in dashboard.widgets(123):
        q = x["rawConfiguration"]["nrqlQueries"][0]
        assert q["accountIds"] == [123] and q["query"].startswith("SELECT") and "service.name" in q["query"]
        assert x["visualization"]["id"] in dashboard.VIZ.values()
