-- Import of the connected weather source, unchanged.
select wetterstation_id, gemessen_am, temperatur_c, luftfeuchte_prozent, niederschlag_mm, niederschlagsform, windboe_ms
from {{ source('wetter', 'messwerte') }}
