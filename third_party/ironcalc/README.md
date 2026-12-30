# third_party/ironcalc — vendored IronCalc 0.9.1

This directory contains a vendored copy of IronCalc 0.9.1, wired in through
`[patch.crates-io]` in the workspace root `Cargo.toml`:

- `ironcalc/` — upstream `ironcalc` crate 0.9.1 (unmodified), MIT OR Apache-2.0.
- `ironcalc_base/` — upstream `ironcalc_base` crate 0.9.1 with Quire's
  V040-B10 compatibility patches, MIT OR Apache-2.0.

Original license files are kept alongside each crate (`LICENSE-MIT`,
`LICENSE-APACHE-2.0`, and `ironcalc_base/THIRD-PARTY-NOTICES.md`).

## Why vendored

Quire's B10 formula-recalculation verification found three places where
IronCalc 0.9.1 disagreed with Microsoft Excel on the 283-cell corpus
(`crates/quire-office-meta/tests/fixtures/v040_b10_formula_corpus.xlsx`).
Quire's wrapper layer cannot fix arbitrary nested formulas evaluated inside
IronCalc, so the three fixes live in `ironcalc_base`:

1. **`TEXT` numeric text coercion** (`ironcalc_base/src/functions/text/common.rs`, `fn_text`):
   numeric strings such as `"42"` are parsed to a number before applying the
   format code (`TEXT("42","0.00")` → `"42.00"`). Non-numeric text is still
   returned unchanged. Applies to scalar and array elements.
2. **`TEXTJOIN` ignore_empty** (`ironcalc_base/src/functions/text/common.rs`, `fn_textjoin`):
   when `ignore_empty` is `TRUE`, empty string arguments are skipped in
   addition to empty cells.
3. **Excel 1900 date serial system** (`ironcalc_base/src/formatter/dates.rs`,
   `ironcalc_base/src/functions/date_and_time.rs`):
   serials 1–59 map to 1900-01-01–1900-02-28, serial 60 is Excel's fictional
   1900-02-29, and serial 61 onwards is unchanged. `DATE(1900,1,1)` is now 1,
   `DATE(1900,2,29)` is 60, and `YEAR`/`MONTH`/`DAY` use the Excel serial
   mapping (so `DAY(60)` is 29). `from_excel_date(60)` returns 1900-02-28 as
   the closest representable `chrono::NaiveDate`; date-part extraction uses
   `excel_serial_to_ymd` instead.

Upstream's own `#[cfg(test)]` tests in `ironcalc_base/src/test/` still encode
the old pre-fix behavior for early 1900 dates; they are not compiled or run by
the Quire workspace gates (the crate is consumed as a dependency). All three
edits are marked with `Quire patch (V040-B10)` comments in the source.

See `docs/v040/xlsx-recalc-report.md` for the corpus, comparison results, and
gate output.