-- Joining stations and weather must neither lose nor double a stop.
select * from (select sum(halte) as gezaehlt from {{ ref('bahn_puenktlichkeit') }})
cross join (select count(*) as geladen from {{ source('bahn', 'bahn_halte') }}
            where coalesce(abfahrt_geplant, ankunft_geplant) is not null
              and lower(zuggattung) not in ('bus','bsv','buswe','swebu','sev','taxi'))
where gezaehlt <> geladen
