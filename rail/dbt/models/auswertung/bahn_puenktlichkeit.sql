{{ config(materialized='table', post_hook=[
    "insert into {{ this }} {{ puenktlichkeit_im_quartal(2) }}",
    "insert into {{ this }} {{ puenktlichkeit_im_quartal(3) }}",
    "insert into {{ this }} {{ puenktlichkeit_im_quartal(4) }}"]) }}
-- The only precomputed result: every report reads it instead of 18 million stops (0.3 instead of 2 to 3 seconds).
-- One quarter after the other: all at once needs more memory than a query may use here. Until the last one is
-- written (some seconds), reports show only a part.
{{ puenktlichkeit_im_quartal(1) }}
