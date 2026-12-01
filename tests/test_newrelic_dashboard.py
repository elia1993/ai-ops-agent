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


def test_infrastructure_page_covers_db_compute_network_without_overlap():
    w = dashboard.infra_widgets(123)
    taken = set()
    for x in w:
        box = x["layout"]
        assert box["column"] + box["width"] - 1 <= 12
        cells = {
            (r, c)
            for r in range(box["row"], box["row"] + box["height"])
            for c in range(box["column"], box["column"] + box["width"])
        }
        assert not (cells & taken), x["title"]
        taken |= cells
    queries = " ".join(x["rawConfiguration"]["nrqlQueries"][0]["query"] for x in w)
    for needed in (
        "db_query",
        "db_error",
        "db_slow_query",
        "job_resources",
        "cpu_pct",
        "max_rss_mb",
        "dependency_error",
        "status",
    ):
        assert needed in queries, needed


def test_dashboard_has_overview_and_infrastructure_pages():
    names = [p["name"] for p in dashboard.dashboard_input(1)["pages"]]
    assert names == ["Overview", "Infrastructure"]


def test_infrastructure_panels_exclude_drills():
    for x in dashboard.infra_widgets(1):
        assert "drill IS NULL" in x["rawConfiguration"]["nrqlQueries"][0]["query"], x["title"]


def test_only_supported_visualizations():
    supported = {"viz.line", "viz.area", "viz.bar", "viz.billboard", "viz.pie", "viz.table", "viz.markdown"}
    for page in dashboard.dashboard_input(1)["pages"]:
        for w in page["widgets"]:
            assert w["visualization"]["id"] in supported, (w["title"], w["visualization"]["id"])
