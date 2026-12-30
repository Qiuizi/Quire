# Third-Party Components

## Vendored: IronCalc 0.9.1 (`third_party/ironcalc`)

- Components: `ironcalc` 0.9.1 (unmodified) and `ironcalc_base` 0.9.1
  (modified), vendored from crates.io and wired via `[patch.crates-io]` in
  `Cargo.toml`.
- License: MIT OR Apache-2.0. Upstream `LICENSE-MIT` and
  `LICENSE-APACHE-2.0` (plus `ironcalc_base/THIRD-PARTY-NOTICES.md`) are
  preserved inside `third_party/ironcalc/ironcalc/` and
  `third_party/ironcalc/ironcalc_base/`.
- Modifications (V040-B10, Excel compatibility; all in `ironcalc_base`):
  1. `src/functions/text/common.rs` (`fn_text`): coerce numeric text to a
     number before applying the format code.
  2. `src/functions/text/common.rs` (`fn_textjoin`): with
     `ignore_empty=TRUE`, also skip empty string arguments.
  3. `src/formatter/dates.rs` and `src/functions/date_and_time.rs`: adopt
     Excel's 1900 date serial system (1–59 = 1900-01-01–1900-02-28,
     fictional 1900-02-29 = 60, 61+ unchanged; `YEAR`/`MONTH`/`DAY` extract
     from the Excel serial mapping).
- Details and verification: `third_party/ironcalc/README.md` and
  `docs/v040/xlsx-recalc-report.md`.

## Non-vendored comparison spike: Formualizer 0.18.0

- Used only in an external temporary crate (not a Quire dependency, not in
  `Cargo.toml`/`Cargo.lock`) to cross-check the same 283-cell formula corpus:
  283/283 = 100.00% agreement with Excel cached values.
- License: MIT OR Apache-2.0.