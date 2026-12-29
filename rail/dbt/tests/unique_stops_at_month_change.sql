-- The loader checks that a stop is unique within its month (all at once needs too much memory here).
-- Left over: trains around midnight at the end of a month could be in both files.
select halt_id, count(*) as n
from {{ source('bahn', 'bahn_halte') }}
where day(zeit) = 1 or zeit >= last_day_of_month(zeit)
group by halt_id
having count(*) > 1
