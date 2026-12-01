import importlib.util
import pathlib

spec = importlib.util.spec_from_file_location("dashboard", pathlib.Path(__file__).parents[1] / "newrelic" / "dashboard.py")
dashboard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(dashboard)


def _cells(w):
    box = w["layout"]
    return {
        (r, c) for r in range(box["row"], box["row"] + box["height"]) for c in range(box["column"], box["column"] + box["width"])
    }


def test_pages_fit_a_12_column_grid_without_overlap():
    for page in dashboard.dashboard_input(123)["pages"]:
        taken = set()
        for w in page["widgets"]:
            assert w["layout"]["column"] + w["layout"]["width"] - 1 <= 12
            cells = _cells(w)
            assert not (cells & taken), (page["name"], w["title"])
            taken |= cells


def test_product_page_keeps_the_grafana_panels_in_sync():
    titles = [w["title"] for w in dashboard.dashboard_input(1)["pages"][2]["widgets"]]
    assert titles[: len(dashboard.grafana.PANELS)] == [p[0] for p in dashboard.grafana.PANELS]


def test_queries_are_scoped_and_slos_exclude_drills():
    for page in dashboard.dashboard_input(123)["pages"]:
        for w in page["widgets"]:
            raw = w["rawConfiguration"]
            if w["visualization"]["id"] == "viz.markdown":
                assert "SLO" in raw["text"]
                continue
            q = raw["nrqlQueries"][0]
            assert q["accountIds"] == [123] and q["query"].startswith("SELECT")
            assert "service.name" in q["query"] or "NrAiIncident" in q["query"]
    slo = [w for w in dashboard.dashboard_input(1)["pages"][0]["widgets"] if "budget" in w["title"].lower()]
    assert slo and all("drill IS NULL" in w["rawConfiguration"]["nrqlQueries"][0]["query"] for w in slo)
