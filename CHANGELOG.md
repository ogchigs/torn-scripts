# Changelog

## Grassy Knoll OC Assistant 1.4.4

- Keep one CPR label on each Organized Crimes role slot. Repaints reuse the existing marked label, update it in place, and remove stacked duplicates.
- Skip slot DOM writes when the label text and highlight state are already current, so the page observer does not retrigger itself.
- Wrap the slot header line inside the role column on narrow screens, including Torn PDA at about 390px.
