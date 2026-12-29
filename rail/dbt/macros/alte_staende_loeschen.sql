{#- Versions older than two months, and files nothing points to any more. The last months stay visible under "Verlauf". -#}
{% macro alte_staende_loeschen() %}
  {% for tabelle in ['rohdaten.bahn_halte', 'rohdaten.wetter_messwerte', 'auswertung.bahn_puenktlichkeit'] %}
    {% do run_query("alter table lakehouse." ~ tabelle ~ " execute expire_snapshots(retention_threshold => '62d')") %}
    {% do run_query("alter table lakehouse." ~ tabelle ~ " execute remove_orphan_files(retention_threshold => '7d')") %}
  {% endfor %}
{% endmacro %}
