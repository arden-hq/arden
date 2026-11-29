# Brand marks

Vendored service logos for connection cards and outside-source identity. Source: <https://logos.lndev.me/logos/<slug>.svg>,
retrieved 2026-08-11.

All marks are trademarks of their respective owners and are used here only to identify the
service a connection talks to or the source of a suggestion. Do not restyle them beyond size.

Consumers include connection/security surfaces, ProposalRow and HomeOffer source lines.
The parent owns placement and spacing; BrandMark owns artwork, theme handling and the
unknown-slug letter fallback. New identity contexts still need the vendor's brand guidelines.

`logos.tsx` is the single source — the SVG path data is inlined verbatim from the files above.
Marks whose artwork is near-black or near-white are flagged `mono: true` and repainted with
`currentColor` so they survive both themes; polychrome marks keep their brand colors.

These are deliberately **not** in `components/icons.tsx`: that module wraps Hugeicons, which
are stroke-based and inherit `currentColor` at a shared size scale. Brand marks are filled,
multi-color, and carry their own viewBox aspect.
