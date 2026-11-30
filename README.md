# GeoFind

Interaktivní mapa a kvíz ke geomorfologii Česka. Učivo je převzaté z dokumentu `Geomorfologie Česka.docx`. Statistiky se ukládají v prohlížeči.

```sh
npm ci
npm run dev
npm test
npm run build
```

Vercel publikuje adresář `dist`. Pro běh aplikace stačí statické soubory z buildu.

## Mapová data

Hranice geomorfologických jednotek podle P. Mackovčina (ed.) a kol. (2005) poskytuje [AOPK ČR](https://geoportal.gov.cz/php/micka/record/basic/F2A91622-4AF9-41E7-B5DE-E4C2A0905C54) pod licencí [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Hranice jsou sloučené a zjednodušené pro zobrazení na webu. Pro oba plutony mapa ukazuje doložené výchozy podle [Ústavu geoniky AV ČR](https://www.ugn.cas.cz/other/map/azrock/lokalita/stribrna_skalice.html) a [Masarykovy univerzity](https://pruvodce.geol.morava.sci.muni.cz/seznam_GPS.htm).

Katalog a mapové vrstvy lze aktualizovat příkazem `python scripts/build-map.py`. Generátor potřebuje Python, Shapely 2.x a přístup k mapové službě AOPK ČR.

## Písma

[Bricolage Grotesque](public/licenses/bricolage-grotesque.txt) a [Atkinson Hyperlegible Next](public/licenses/atkinson-hyperlegible-next.txt) jsou distribuována pod licencí SIL Open Font License 1.1.
