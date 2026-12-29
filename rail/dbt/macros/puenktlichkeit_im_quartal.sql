{% macro puenktlichkeit_im_quartal(quartal) %}
select datum, wochentag, stunde, bahnhof, bundesland, zugart, wetterlage,
       count(*) as halte,
       count_if(ist_puenktlich) as puenktlich,
       count_if(not ist_puenktlich) as verspaetet,
       count_if(ist_ausgefallen) as ausgefallen,
       coalesce(sum(greatest(verspaetung_min, 0)), 0) as verspaetungsminuten
from {{ ref('bahn_halte_mit_wetter') }}
where quarter(datum) = {{ quartal }}
group by datum, wochentag, stunde, bahnhof, bundesland, zugart, wetterlage
{% endmacro %}
