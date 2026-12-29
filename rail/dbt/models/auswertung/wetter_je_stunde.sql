-- German local time like the timetable. When the clocks go back, the hour that comes twice is merged.
with stunden as (
    select wetterstation_id,
           cast(date_trunc('hour', gemessen_am at time zone 'Europe/Berlin') as timestamp(6)) as stunde,
           avg(temperatur_c) as temperatur_c, max(niederschlag_mm) as niederschlag_mm,
           max(windboe_ms) as windboe_ms, max(niederschlagsform) as niederschlagsform
    from {{ ref('wetter_messwerte') }}
    group by 1, 2
)
select wetterstation_id, stunde, temperatur_c, niederschlag_mm, windboe_ms,
       case when windboe_ms >= 17.2 then 'Sturm'                                               -- Beaufort 8
            when niederschlag_mm > 0 and niederschlagsform in (7, 8) then 'Schnee'             -- solid or mixed
            when niederschlag_mm > 0 and temperatur_c <= 0 then 'Schnee'
            when niederschlag_mm >= 2.5 then 'Starker Regen'
            when niederschlag_mm > 0 then 'Regen'
            when temperatur_c < 0 then 'Frost'
            when temperatur_c >= 30 then 'Hitze'
            when temperatur_c is not null and niederschlag_mm is not null then 'Trocken' end as wetterlage
from stunden
