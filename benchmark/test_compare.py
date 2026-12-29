import re
import unittest

import duckdb

from compare import compare, query


class CompareTest(unittest.TestCase):
    def setUp(self):
        self.conn = duckdb.connect()
        self.addCleanup(self.conn.close)
        self.conn.execute("""
            CREATE TABLE fixture(eva_nummer VARCHAR, zeit TIMESTAMP, verspaetung_min INTEGER);
            INSERT INTO fixture VALUES ('1', '2026-03-01', 10), ('1', '2026-03-03', -1),
                (NULL, '2026-03-03', 3), ('2', '2026-04-01', 9),
                ('2', '2026-12-01', 100);
        """)

    def test_snapshot_is_identical_in_both_dialects(self):
        a = query("duckdb", 314, "month")
        b = query("trino", 314, "month")
        self.assertIn("AT (VERSION => 314)", a)
        self.assertIn("FOR VERSION AS OF 314", b)
        self.assertEqual(a.replace("AT (VERSION => 314)", ""), b.replace("FOR VERSION AS OF 314", ""))
        for bad in (0, -1, True, "1; select 1"):
            with self.assertRaises(ValueError):
                query("duckdb", bad, "year")

    def test_totals_date_boundaries_and_result_parity(self):
        def run(sql):
            return self.conn.execute(re.sub(
                r"lakehouse\.rohdaten\.bahn_halte (?:AT \(VERSION => 314\)|FOR VERSION AS OF 314)",
                "fixture", sql)).fetchall()

        report = compare({"duckdb": run, "trino": run}, 314, 2)
        self.assertEqual(report["month"]["source_rows"], 3)
        self.assertEqual(report["month"]["delay_minutes"], 12)
        self.assertEqual(report["year"]["source_rows"], 4)
        self.assertEqual(report["year"]["delay_minutes"], 21)
        self.assertEqual(len(report["year"]["latency_ms"]["duckdb"]["repeats"]), 2)

    def test_rejects_empty_or_divergent_results(self):
        with self.assertRaisesRegex(ValueError, "empty result"):
            compare({"duckdb": lambda _: [], "trino": lambda _: []}, 314, 1)
        with self.assertRaisesRegex(ValueError, "result mismatch"):
            compare({"duckdb": lambda _: [(1, 1, 3)],
                     "trino": lambda _: [(1, 1, 4)]}, 314, 1)


if __name__ == "__main__":
    unittest.main()
