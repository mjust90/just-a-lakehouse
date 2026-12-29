-- Every stop of a train with its station and the weather there in the hour of the planned time.
-- Trains only: replacement buses have their own timetable and would distort the punctuality.
with halte as (
    select h.halt_id, h.fahrt_id, b.bahnhof, b.bundesland, b.wetterstation_id,
           case when h.zuggattung in ('ICE','IC','EC','ECE','RJ','RJX','NJ','EN','FLX','TGV','EUR','WB') then 'Fernverkehr'
                when h.zuggattung = 'S' then 'S-Bahn' else 'Regionalverkehr' end as zugart,
           h.zuggattung, h.linie, h.zugnummer, h.ziel,
           coalesce(h.abfahrt_geplant, h.ankunft_geplant) as geplant_am,
           coalesce(case when h.abfahrt_geplant is not null then h.abfahrt_faellt_aus else h.ankunft_faellt_aus end, false) as ist_ausgefallen,
           h.verspaetung_min
    from {{ source('bahn', 'bahn_halte') }} h
    join {{ ref('bahn_bahnhoefe') }} b on h.eva_nummer = b.eva_nummer
    where coalesce(h.abfahrt_geplant, h.ankunft_geplant) is not null
      and lower(h.zuggattung) not in ('bus','bsv','buswe','swebu','sev','taxi')
)
select h.halt_id, h.fahrt_id, h.bahnhof, h.bundesland, h.zugart, h.zuggattung, h.linie, h.zugnummer, h.ziel,
       h.geplant_am, cast(h.geplant_am as date) as datum,
       cast(day_of_week(h.geplant_am) as integer) as wochentag, cast(hour(h.geplant_am) as integer) as stunde,
       h.ist_ausgefallen,
       case when not h.ist_ausgefallen then h.verspaetung_min end as verspaetung_min,
       case when not h.ist_ausgefallen then h.verspaetung_min < 6 end as ist_puenktlich,
       coalesce(w.wetterlage, 'Unbekannt') as wetterlage, w.temperatur_c, w.niederschlag_mm, w.windboe_ms
from halte h
left join {{ ref('wetter_je_stunde') }} w
  on w.wetterstation_id = h.wetterstation_id and w.stunde = date_trunc('hour', h.geplant_am)
