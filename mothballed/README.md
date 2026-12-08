# Mothballed

Pieces Luke has retired but may want back. Nothing here is loaded by the app.

- **`liv-face-mark.svg`** — the Liv button's face drawing (2026-12-03 → 12-07), replaced by a
  speech bubble with a sparkle. To restore: put the `<svg class="liv-mark">` back inside
  `#livBtn` in index.html and bring back its styles — `.liv-face { fill: currentColor; }`,
  `.liv-spark` filled gold (`var(--liv-spark, #f3c145)`) with a 22-unit `--accent-dark` rim
  (`paint-order: stroke`), the svg at 100% of the button, and the three marks pulsing with
  staggered delays (0, −0.2s, −0.4s) while talking (see git history of styles.css, 2026-12-07).
