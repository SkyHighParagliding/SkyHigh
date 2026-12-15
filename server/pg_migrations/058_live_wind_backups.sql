-- Automatic backup stations for live wind (approved by Jon, 15 Dec 2026; DECISION-032).
-- The second station ("liveStationIdAlt") now takes over when the main one is down.
-- Every change checks the old value first, so a station changed in Admin is left alone.

-- Dead main stations replaced.
UPDATE sites SET "liveStationId" = 'bom-IDV60801-94881' WHERE id = 'mt-terrible' AND "liveStationId" = 'IKEVIN1';
UPDATE sites SET "liveStationId" = 'bom-IDV60801-94891' WHERE id = 'yarragon' AND "liveStationId" = 'livewind-99806';

-- Ocean Grove's backup is sheltered (max 6 kt when Point Lonsdale had 19): South Channel Island instead.
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94853' WHERE id = 'ocean-grove' AND "liveStationIdAlt" = 'IOCEAN111';

-- The same station direct from BOM, for when LiveWind fails.
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94846' WHERE id = 'bells-beach' AND "liveStationId" = 'livewind-94846' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94886' WHERE id = 'eagles-nest' AND "liveStationId" = 'livewind-94886' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94906' WHERE id = 'mt-buffalo-reed-s-lookout-paraglider-launch' AND "liveStationId" = 'livewind-94906' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94872' WHERE id = 'mt-dandenong' AND "liveStationId" = 'livewind-94872' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94835' WHERE id = 'mt-sugarloaf' AND "liveStationId" = 'livewind-94835' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94892' WHERE id = 'rhyll-phillip-island' AND "liveStationId" = 'livewind-94892' AND COALESCE("liveStationIdAlt", '') = '';

-- A different station nearby with a good match.
UPDATE sites SET "liveStationIdAlt" = 'wport-104' WHERE id IN ('flinders-monument', 'cairns-bay') AND "liveStationId" = 'livewind-2010' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'wport-104' WHERE id = 'dunvegan-road-phillip-island' AND "liveStationId" = 'ISURFB3' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'bom-IDV60801-94853' WHERE id = 'portsea' AND "liveStationId" = 'livewind-2003' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'IAPOLL7' WHERE id = 'marriners-lookout' AND "liveStationId" = 'IAPOLL12' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'ILONGW11' WHERE id = 'locksley-field' AND "liveStationId" = 'ILOCKS1' AND COALESCE("liveStationIdAlt", '') = '';
UPDATE sites SET "liveStationIdAlt" = 'IMANSF82' WHERE id = 'the-paps' AND "liveStationId" = 'IMANSF25' AND COALESCE("liveStationIdAlt", '') = '';
