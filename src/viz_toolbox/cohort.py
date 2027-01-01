"""Finite case statistics and within-case contrasts for scalar outputs."""

import csv
import html
import itertools
import math
from collections import defaultdict

import numpy as np


def write_table(path, header, rows):
    with path.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.writer(handle)
        writer.writerow(header)
        writer.writerows(rows)


def summarize(values):
    data = np.asarray(values, dtype=float)
    q1, median, q3 = np.percentile(data, [25, 50, 75])
    low = high = ""
    if len(data) > 1:
        random = np.random.default_rng(42)
        means = np.concatenate([
            random.choice(data, size=(100, len(data))).mean(axis=1) for _ in range(20)
        ])
        low, high = np.percentile(means, [2.5, 97.5])
    return [len(data), data.mean(), data.std(ddof=0), data.min(), q1, median, q3, data.max(), low, high]


def cohort_rows(rows):
    samples = defaultdict(lambda: defaultdict(lambda: defaultdict(dict)))
    for case, frame, analysis, kind, image, metric, value in rows:
        if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
            samples[analysis, kind, metric][image][case][frame] = value
    for (analysis, kind, metric), groups in sorted(samples.items()):
        prefix = [analysis, kind, metric]
        for image, cases in groups.items():
            means = [np.mean(list(frames.values())) for frames in cases.values()]
            yield [*prefix, image, "", *summarize(means)]
        if kind == "roi-robustness":
            continue
        for a, b in itertools.combinations((key for key in groups if key != "pooled"), 2):
            differences = []
            for case in sorted(groups[a].keys() & groups[b].keys()):
                left, right = groups[a][case], groups[b][case]
                common = sorted(left.keys() & right.keys())
                if common:
                    differences.append(np.mean([left[i] - right[i] for i in common]))
            if differences:
                yield [*prefix, a, b, *summarize(differences)]


def write_summary(output, rows):
    header = ["analysis", "type", "metric", "A", "B", "cases", "mean", "sd", "min",
              "q1", "median", "q3", "max", "ci95_low", "ci95_high"]
    summary = list(cohort_rows(rows))
    write_table(output / "summary.csv", header, summary)

    def cell(value):
        return html.escape(f"{value:.6g}" if isinstance(value, float) else str(value))

    def line(tag, values):
        return "<tr>" + "".join(f"<{tag}>{cell(v)}</{tag}>" for v in values) + "</tr>"

    report = """<!doctype html><meta charset="utf-8"><title>Cohort results</title>
<style>body{font:15px system-ui;color:#142338;margin:2rem}table{border-collapse:collapse}
td,th{padding:.45rem;text-align:right;border-bottom:1px solid #ddd;font-variant-numeric:tabular-nums}
th{position:sticky;top:0;background:#e1effa}tr:hover{background:#eefaff}</style>
<h1>Cohort results</h1><p>Each case contributes one mean of its finite slices.
Rows with B show A minus B on matched frames within each case.
Intervals use 2,000 case bootstrap samples and are omitted for single cases.
See results.csv for missing or invalid observations.</p><table>"""
    report += line("th", header) + "".join(line("td", row) for row in summary) + "</table>"
    (output / "summary.html").write_text(report, encoding="utf-8")
